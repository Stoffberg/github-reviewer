import fs from "node:fs";
import path from "node:path";

import { readBaselines, recordBaselines, relevantBaselines } from "./baselines.ts";
import { preflight, runCodex, type CodexRun } from "./codex.ts";
import { config } from "./config.ts";
import { discoverReviews } from "./discovery.ts";
import { classifyFailure, type FailureClassification } from "./failures.ts";
import * as github from "./github.ts";
import {
  appendHistory,
  completedReviews,
  consecutiveChangesRequested,
  historyForPullRequest,
  readHistory,
  type PreviousBlockerStatus,
} from "./history.ts";
import { logInfo } from "./log.ts";
import { pruneOldArtifacts } from "./maintenance.ts";
import { notify } from "./notify.ts";
import { buildPrompt } from "./prompt.ts";
import { shortSha, type Review } from "./pull-request.ts";
import { isRetryable, parseReviewResult, type ReviewResult } from "./review-result.ts";
import { ReviewPool } from "./review-pool.ts";
import type { ReviewState } from "./state.ts";
import { browserSessionName, cleanUpWorkspace, prepareWorkspace } from "./workspace.ts";

const terminalVerdicts = ["approved", "changes_requested", "blocked", "dry_run"];
const firstPauseMs = 5 * 60 * 1000;
const maximumPauseMs = 60 * 60 * 1000;
const usageLimitFallbackPauseMs = 30 * 60 * 1000;
const maximumPollBackoffMs = 15 * 60 * 1000;
const pruneIntervalMs = 24 * 60 * 60 * 1000;
const notifyAfterReviewFailures = 3;

type Pause = { until: number; kind: string; detail: string };

type ReviewOutcome = {
  result: ReviewResult;
  run: CodexRun | null;
  reviewedHead: string;
};

export class Supervisor {
  private readonly state: ReviewState;
  private readonly viewerLogin: string;
  private readonly pool: ReviewPool;
  private readonly ownsMaintenance: boolean;
  private pause: Pause | null = null;
  private pauseCount = 0;
  private incidentNotified = false;
  private consecutivePollFailures = 0;
  private lastPollFoundReviews = true;
  private lastPruneAt = 0;

  constructor(options: { state: ReviewState; viewerLogin: string; ownsMaintenance: boolean }) {
    this.state = options.state;
    this.viewerLogin = options.viewerLogin;
    this.ownsMaintenance = options.ownsMaintenance;
    this.pool = new ReviewPool(config.maxConcurrentReviews());
  }

  async run(): Promise<void> {
    const check = await preflight(this.viewerLogin);
    if (!check.ok) {
      await this.enterPause({ scope: "environment", kind: check.kind, retryAt: null }, check.detail);
    }

    while (true) {
      const delayMs = await this.pollOnce();
      if (config.once()) {
        await this.pool.idle();
        return;
      }
      await sleep(delayMs);
    }
  }

  private async pollOnce(): Promise<number> {
    this.pruneWhenDue();

    if (this.pause !== null) {
      const resumed = await this.tryResume();
      if (!resumed) {
        return config.pollMs();
      }
    }

    const freeSlots = this.pool.freeSlots();
    if (freeSlots === 0) {
      return config.pollMs();
    }

    let reviews: Review[];
    try {
      reviews = await discoverReviews({
        viewerLogin: this.viewerLogin,
        state: this.state,
        limit: freeSlots,
        runningKeys: this.pool.runningKeys(),
      });
    } catch (error) {
      this.consecutivePollFailures += 1;
      const delayMs = Math.min(config.pollMs() * 2 ** (this.consecutivePollFailures - 1), maximumPollBackoffMs);
      logInfo("poll failed", {
        error: (error as Error).message,
        consecutiveFailures: this.consecutivePollFailures,
        nextPollInMs: delayMs,
      });
      return delayMs;
    }

    if (this.consecutivePollFailures > 0) {
      logInfo("poll recovered", { afterFailures: this.consecutivePollFailures });
      this.consecutivePollFailures = 0;
    }

    if (reviews.length === 0 && this.pool.freeSlots() === this.pool.maximumWorkers && this.lastPollFoundReviews) {
      logInfo("no reviewable PRs");
    }
    this.lastPollFoundReviews = reviews.length > 0 || this.pool.freeSlots() < this.pool.maximumWorkers;

    if (this.pause !== null) {
      return config.pollMs();
    }
    for (const review of reviews.slice(0, freeSlots)) {
      this.pool.start(review.key, () => this.runReview(review));
    }
    return config.pollMs();
  }

  private pruneWhenDue(): void {
    if (!this.ownsMaintenance || Date.now() - this.lastPruneAt < pruneIntervalMs) {
      return;
    }
    this.lastPruneAt = Date.now();
    try {
      pruneOldArtifacts();
    } catch (error) {
      logInfo("artifact pruning failed", { error: (error as Error).message });
    }
  }

  private async enterPause(failure: FailureClassification, detail: string): Promise<void> {
    this.pauseCount += 1;

    let durationMs = Math.min(firstPauseMs * 2 ** (this.pauseCount - 1), maximumPauseMs);
    if (failure.kind === "codex-usage-limit") {
      durationMs = failure.retryAt === null ? usageLimitFallbackPauseMs : failure.retryAt.getTime() - Date.now() + 60_000;
    }

    const until = Date.now() + durationMs;
    if (this.pause !== null && this.pause.until > until) {
      return;
    }

    this.pause = { until, kind: failure.kind, detail };
    logInfo("pausing reviews", { kind: failure.kind, until: new Date(until).toISOString(), detail });

    if (!this.incidentNotified) {
      this.incidentNotified = true;
      await notify(
        "GitHub reviewer paused",
        `${describeFailureKind(failure.kind)}. Retrying at ${new Date(until).toLocaleTimeString()}.`,
      );
    }
  }

  private async tryResume(): Promise<boolean> {
    if (this.pause === null) {
      return true;
    }
    if (Date.now() < this.pause.until) {
      return false;
    }

    const check = await preflight(this.viewerLogin);
    if (!check.ok) {
      await this.enterPause({ scope: "environment", kind: check.kind, retryAt: null }, check.detail);
      return false;
    }

    logInfo("resuming reviews", { afterPause: this.pause.kind });
    this.pause = null;
    return true;
  }

  private async recordHealthyReview(): Promise<void> {
    if (this.pause !== null) {
      return;
    }
    this.pauseCount = 0;
    if (this.incidentNotified) {
      this.incidentNotified = false;
      await notify("GitHub reviewer recovered", "Reviews are completing again.");
    }
  }

  private async runReview(review: Review): Promise<void> {
    const reviewLabel = { repo: `${review.owner}/${review.repo}`, pr: review.number };
    logInfo("starting review", { ...reviewLabel, head: review.headSha, trigger: review.trigger?.kind });

    if (!config.dryRun()) {
      await this.replaceReactions(review, ["+1", "confused"], "eyes");
    }

    try {
      const outcome = await this.reviewWithCodex(review);
      const { result, run, reviewedHead } = outcome;

      if (!config.dryRun() && !config.skipCodex()) {
        this.recordResult(review, reviewedHead, result, run);
      }

      if (!config.dryRun()) {
        await this.replaceReactions(review, ["eyes"], terminalReaction(result));
      }

      logInfo("finished review", {
        ...reviewLabel,
        result,
        durationMs: run?.durationMs,
        usage: run?.usage,
      });
      await this.recordHealthyReview();
    } catch (error) {
      await this.handleReviewFailure(review, (error as Error).message);
    }
  }

  private async reviewWithCodex(review: Review): Promise<ReviewOutcome> {
    const workspace = await prepareWorkspace(review);
    const preparedReview: Review = { ...review, headSha: workspace.head };
    const fileStem = `${preparedReview.repo}-${preparedReview.number}-${shortSha(preparedReview.headSha)}`;
    const outputFile = path.join(config.stateDirectory(), `github-review-${fileStem}.json`);
    const promptFile = path.join(config.stateDirectory(), `github-review-prompt-${fileStem}.txt`);
    const transcriptFile = path.join(config.transcriptsDirectory(), `${fileStem}-${Date.now()}.jsonl.gz`);

    try {
      const history = historyForPullRequest(readHistory(this.state.historyFile), review.key);
      const prompt = buildPrompt(preparedReview, this.viewerLogin, workspace.worktreePath, {
        previousReviews: completedReviews(history),
        consecutiveChangesRequested: consecutiveChangesRequested(history),
        baselines: relevantBaselines(readBaselines(config.baselinesFile()), preparedReview),
      });
      fs.writeFileSync(promptFile, prompt);

      if (config.skipCodex()) {
        logInfo("skipped Codex by config", { repo: `${review.owner}/${review.repo}`, pr: review.number, promptFile });
        return { result: { verdict: "skipped", promptFile }, run: null, reviewedHead: workspace.head };
      }

      const run = await runCodex({
        repoPath: workspace.worktreePath,
        outputFile,
        prompt,
        browserSession: browserSessionName(workspace.worktreePath),
        transcriptFile,
      });
      const result = parseReviewResult(fs.readFileSync(outputFile, "utf8").trim());
      if (result.reviewedHead === undefined || result.reviewedHead === "") {
        result.reviewedHead = workspace.head;
      }

      const reviewedHead = /^[0-9a-f]{40}$/.test(String(result.reviewedHead)) ? String(result.reviewedHead) : workspace.head;
      return { result, run, reviewedHead };
    } finally {
      await cleanUpWorkspace(review, workspace);
    }
  }

  private recordResult(review: Review, reviewedHead: string, result: ReviewResult, run: CodexRun | null): void {
    const retryable = isRetryable(result);

    if (retryable) {
      this.state.markRetryable(review.key, reviewedHead, result);
    } else {
      this.state.markHandled(review.key, reviewedHead, result);
    }

    appendHistory(this.state.historyFile, {
      at: new Date().toISOString(),
      key: review.key,
      headSha: reviewedHead,
      trigger: review.trigger?.kind,
      verdict: String(result.verdict ?? "unknown"),
      githubAction: typeof result.githubAction === "string" ? result.githubAction : undefined,
      retryable,
      blockers: Array.isArray(result.blockers) ? result.blockers : [],
      previousBlockers: Array.isArray(result.previousBlockers) ? (result.previousBlockers as PreviousBlockerStatus[]) : [],
      durationMs: run?.durationMs,
      usage: run?.usage ?? null,
    });

    const recorded = recordBaselines(config.baselinesFile(), review, result.baselineChecks);
    if (recorded > 0) {
      logInfo("recorded baseline checks", { repo: review.repo, baseRef: review.baseRef, recorded });
    }
  }

  private async handleReviewFailure(review: Review, message: string): Promise<void> {
    const failure = classifyFailure(message);
    const reviewLabel = { repo: `${review.owner}/${review.repo}`, pr: review.number };

    appendHistory(this.state.historyFile, {
      at: new Date().toISOString(),
      key: review.key,
      headSha: review.headSha,
      trigger: review.trigger?.kind,
      verdict: "failed",
      failureKind: failure.kind,
      error: message.slice(0, 1_000),
    });

    if (failure.scope === "environment") {
      if (!config.dryRun()) {
        await this.replaceReactions(review, ["eyes"], null);
      }
      logInfo("review interrupted by environment failure", { ...reviewLabel, kind: failure.kind, error: message });
      await this.enterPause(failure, message.slice(0, 500));
      return;
    }

    if (!config.dryRun()) {
      await this.replaceReactions(review, ["eyes"], "confused");
    }

    const stored = this.state.recordFailure(review.key, review.headSha, "review-failed", message);
    logInfo("review failed", {
      ...reviewLabel,
      error: message,
      attempts: stored.attempts,
      nextAttemptAt: stored.nextAttemptAt,
    });

    if (stored.attempts === notifyAfterReviewFailures) {
      await notify(
        "GitHub reviewer keeps failing a PR",
        `${review.repo}#${review.number} failed ${stored.attempts} times. Next try ${new Date(stored.nextAttemptAt).toLocaleTimeString()}.`,
      );
    }
  }

  private async replaceReactions(review: Review, removeContents: string[], addContent: string | null): Promise<void> {
    const reviewLabel = { repo: `${review.owner}/${review.repo}`, pr: review.number };

    if (addContent !== null) {
      try {
        await github.addIssueReaction(review.owner, review.repo, review.number, addContent);
      } catch (error) {
        logInfo("PR reaction failed", { ...reviewLabel, reaction: addContent, error: (error as Error).message });
      }
    }

    try {
      const reactions = await github.issueReactions(review.owner, review.repo, review.number);
      for (const reaction of reactions) {
        if (removeContents.includes(reaction.content) && reaction.user?.login === config.reviewerLogin()) {
          await github.deleteIssueReaction(review.owner, review.repo, review.number, reaction.id);
        }
      }
    } catch (error) {
      logInfo("PR reaction removal failed", { ...reviewLabel, reactions: removeContents, error: (error as Error).message });
    }
  }
}

function terminalReaction(result: ReviewResult): string {
  if (isRetryable(result)) {
    return "confused";
  }
  if (typeof result.verdict === "string" && terminalVerdicts.includes(result.verdict)) {
    return "+1";
  }
  return "confused";
}

function describeFailureKind(kind: string): string {
  const descriptions: Record<string, string> = {
    "codex-usage-limit": "Codex usage limit reached",
    "codex-missing": "Codex binary not found",
    "codex-config": "Codex config failed to load",
    "codex-auth": "Codex login is not valid",
    "github-account": "ws is signed in to the wrong GitHub account",
    github: "GitHub or ws is not reachable",
    network: "Network is unreachable",
  };
  return descriptions[kind] ?? kind;
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
