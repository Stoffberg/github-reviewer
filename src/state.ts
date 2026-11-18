import fs from "node:fs";

import { appendHistory, type HistoryEntry } from "./history.ts";
import { logInfo } from "./log.ts";
import { parsePullRequestKey, type PullRequestRef } from "./pull-request.ts";
import { isAwaitingApproval, isBlockedResult, type ReviewResult } from "./review-result.ts";

export type StoredReview = { headSha: string; at: string; result: ReviewResult };
export type StoredFailure = {
  headSha: string;
  attempts: number;
  at: string;
  nextAttemptAt: string;
  reason: string;
  error: string;
};
export type StoredSkip = { headSha: string | null; at: string; reason: string };

type StateData = {
  version: 2;
  reviews: Record<string, StoredReview>;
  failures: Record<string, StoredFailure>;
  skipped: Record<string, StoredSkip>;
};

type LegacyState = {
  handled?: Record<string, { at?: string; result?: ReviewResult }>;
};

const firstRetryDelayMs = 5 * 60 * 1000;
const maximumRetryDelayMs = 6 * 60 * 60 * 1000;

export class ReviewState {
  readonly file: string;
  readonly historyFile: string;
  private data: StateData;

  constructor(file: string, historyFile: string) {
    this.file = file;
    this.historyFile = historyFile;
    this.data = this.load();
  }

  isHandled(key: string, headSha: string): boolean {
    const entry = this.data.reviews[key];
    if (entry === undefined || entry.headSha !== headSha) {
      return false;
    }
    return !isAwaitingApproval(entry.result);
  }

  handledAt(key: string, headSha: string): string | null {
    const entry = this.data.reviews[key];
    if (entry === undefined || entry.headSha !== headSha) {
      return null;
    }
    return entry.at;
  }

  blockedReviewRefs(): PullRequestRef[] {
    return this.refsWhere((entry) => isBlockedResult(entry.result));
  }

  pendingApprovalRefs(): PullRequestRef[] {
    return this.refsWhere((entry) => isBlockedResult(entry.result) && isAwaitingApproval(entry.result));
  }

  markHandled(key: string, headSha: string, result: ReviewResult): void {
    this.data.reviews[key] = { headSha, at: new Date().toISOString(), result };
    delete this.data.failures[key];
    this.write();
  }

  markRetryable(key: string, headSha: string, result: ReviewResult): StoredFailure {
    if (this.data.reviews[key]?.headSha === headSha) {
      delete this.data.reviews[key];
    }
    return this.recordFailure(key, headSha, "retryable-review-block", JSON.stringify(result));
  }

  recordFailure(key: string, headSha: string, reason: string, error: string): StoredFailure {
    const previous = this.data.failures[key];
    const attempts = previous?.headSha === headSha ? previous.attempts + 1 : 1;
    const delayMs = Math.min(firstRetryDelayMs * 3 ** (attempts - 1), maximumRetryDelayMs);
    const now = Date.now();

    const failure: StoredFailure = {
      headSha,
      attempts,
      at: new Date(now).toISOString(),
      nextAttemptAt: new Date(now + delayMs).toISOString(),
      reason,
      error: error.slice(-4_000),
    };
    this.data.failures[key] = failure;
    this.write();
    return failure;
  }

  activeBackoff(key: string, headSha: string, now = new Date()): StoredFailure | null {
    const failure = this.data.failures[key];
    if (failure === undefined || failure.headSha !== headSha) {
      return null;
    }
    if (new Date(failure.nextAttemptAt) <= now) {
      return null;
    }
    return failure;
  }

  markSkipped(key: string, headSha: string | null, reason: string): boolean {
    const previous = this.data.skipped[key];
    if (previous !== undefined && previous.reason === reason && previous.headSha === headSha) {
      return false;
    }
    this.data.skipped[key] = { headSha, at: new Date().toISOString(), reason };
    this.write();
    return true;
  }

  private refsWhere(predicate: (entry: StoredReview) => boolean): PullRequestRef[] {
    const refs: PullRequestRef[] = [];
    for (const [key, entry] of Object.entries(this.data.reviews)) {
      const ref = parsePullRequestKey(key);
      if (ref !== null && predicate(entry)) {
        refs.push(ref);
      }
    }
    return refs;
  }

  private load(): StateData {
    if (!fs.existsSync(this.file)) {
      return emptyState();
    }

    const raw: unknown = JSON.parse(fs.readFileSync(this.file, "utf8"));
    if (isCurrentState(raw)) {
      return raw;
    }

    const migrated = this.migrateLegacyState(raw as LegacyState);
    fs.copyFileSync(this.file, this.file.replace(/\.json$/, ".v1.json"));
    this.data = migrated;
    this.write();
    return migrated;
  }

  private migrateLegacyState(legacy: LegacyState): StateData {
    const state = emptyState();
    const historyEntries: HistoryEntry[] = [];

    for (const [reviewId, entry] of Object.entries(legacy.handled ?? {})) {
      const match = /^(.+)@(.*)$/.exec(reviewId);
      if (match === null || entry.at === undefined) {
        continue;
      }
      const [, key, headSha] = match;
      const result = entry.result ?? {};

      historyEntries.push({
        at: entry.at,
        key,
        headSha,
        verdict: String(result.verdict ?? "unknown"),
        githubAction: typeof result.githubAction === "string" ? result.githubAction : undefined,
        retryable: result.retryable === true,
        blockers: Array.isArray(result.blockers) ? result.blockers : [],
        source: "migrated",
      });

      const current = state.reviews[key];
      if (current === undefined || entry.at > current.at) {
        state.reviews[key] = { headSha, at: entry.at, result };
      }
    }

    if (!fs.existsSync(this.historyFile)) {
      historyEntries.sort((left, right) => left.at.localeCompare(right.at));
      for (const entry of historyEntries) {
        appendHistory(this.historyFile, entry);
      }
    }

    logInfo("migrated review state", {
      pullRequests: Object.keys(state.reviews).length,
      historyEntries: historyEntries.length,
    });
    return state;
  }

  private write(): void {
    const temporaryFile = `${this.file}.tmp`;
    fs.writeFileSync(temporaryFile, JSON.stringify(this.data));
    fs.renameSync(temporaryFile, this.file);
  }
}

function emptyState(): StateData {
  return { version: 2, reviews: {}, failures: {}, skipped: {} };
}

function isCurrentState(value: unknown): value is StateData {
  return value !== null && typeof value === "object" && (value as { version?: unknown }).version === 2;
}
