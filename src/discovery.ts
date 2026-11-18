import { config } from "./config.ts";
import * as github from "./github.ts";
import { logInfo } from "./log.ts";
import {
  isAuthorAllowed,
  pullRequestKey,
  type ChangedFile,
  type Review,
  type ReviewTrigger,
} from "./pull-request.ts";
import type { ReviewState } from "./state.ts";

export type TriggerSource = "review_request" | "blocked_followup" | "approval_retry" | "manual";

type Candidate = {
  owner: string;
  repo: string;
  number: number;
  source: TriggerSource;
  author: string | null;
};

const maximumPatchLength = 2_000;

export async function discoverReviews(options: {
  viewerLogin: string;
  state: ReviewState;
  limit: number;
  runningKeys: Set<string>;
}): Promise<Review[]> {
  const { viewerLogin, state, limit, runningKeys } = options;
  const manualNumber = config.githubPr();

  if (manualNumber !== null) {
    const reviews: Review[] = [];
    for (const repo of config.repos()) {
      const review = await loadReview(
        { owner: config.owner(), repo, number: Number.parseInt(manualNumber, 10), source: "manual", author: null },
        viewerLogin,
        state,
      );
      if (review !== null) {
        reviews.push(review);
      }
    }
    return reviews;
  }

  const candidates = await reviewCandidates(viewerLogin, state);
  const reviews: Review[] = [];

  for (const candidate of candidates) {
    if (reviews.length >= limit) {
      break;
    }
    if (runningKeys.has(pullRequestKey(candidate))) {
      continue;
    }
    if (!passesSearchFilters(candidate, state)) {
      continue;
    }
    const review = await loadReview(candidate, viewerLogin, state);
    if (review !== null) {
      reviews.push(review);
    }
  }
  return reviews;
}

async function reviewCandidates(viewerLogin: string, state: ReviewState): Promise<Candidate[]> {
  const owner = config.owner();

  const requested: Candidate[] = (await github.searchReviewRequests(owner, viewerLogin)).map((item) => ({
    ...item,
    source: "review_request",
  }));

  const blockedKeys = new Set(state.blockedReviewRefs().map(pullRequestKey));
  const blockedFollowups: Candidate[] = (await github.searchBlockedReviews(owner, viewerLogin))
    .filter((item) => blockedKeys.has(pullRequestKey(item)))
    .map((item) => ({ ...item, source: "blocked_followup" }));

  const approvalRetries: Candidate[] = state
    .pendingApprovalRefs()
    .map((ref) => ({ ...ref, source: "approval_retry", author: null }));

  const seen = new Set<string>();
  const unique: Candidate[] = [];
  for (const candidate of [...approvalRetries, ...requested, ...blockedFollowups]) {
    const key = pullRequestKey(candidate);
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(candidate);
    }
  }
  return unique;
}

function passesSearchFilters(candidate: Candidate, state: ReviewState): boolean {
  const key = pullRequestKey(candidate);

  if (config.excludedPrs().includes(`${candidate.repo}#${candidate.number}`)) {
    state.markSkipped(key, null, "pr-excluded");
    return false;
  }

  if (candidate.author !== null && !isAuthorAllowed(candidate.author, config.reviewAuthors())) {
    const firstSighting = state.markSkipped(key, null, `author-not-allowlisted:${candidate.author}`);
    if (firstSighting) {
      logInfo("skipped PR from non-allowlisted author", {
        repo: `${candidate.owner}/${candidate.repo}`,
        pr: candidate.number,
        author: candidate.author,
      });
    }
    return false;
  }
  return true;
}

async function loadReview(candidate: Candidate, viewerLogin: string, state: ReviewState): Promise<Review | null> {
  const { owner, repo, number } = candidate;

  try {
    const review = reviewFromPull(await github.pull(owner, repo, number), owner, repo);

    if (review.state !== "open") {
      return null;
    }

    if (config.excludedPrs().includes(`${repo}#${number}`)) {
      state.markSkipped(review.key, review.headSha, "pr-excluded");
      return null;
    }

    if (!isAuthorAllowed(review.author, config.reviewAuthors())) {
      const firstSighting = state.markSkipped(review.key, null, `author-not-allowlisted:${review.author ?? "unknown"}`);
      if (firstSighting) {
        logInfo("skipped PR from non-allowlisted author", { repo: `${owner}/${repo}`, pr: number, author: review.author });
      }
      return null;
    }

    if (candidate.source !== "manual" && state.activeBackoff(review.key, review.headSha) !== null) {
      return null;
    }

    const request = await github.latestReviewRequest(owner, repo, number, viewerLogin);
    const trigger = await reviewTrigger(review, viewerLogin, candidate.source, request, state);
    if (trigger === null) {
      return null;
    }

    review.trigger = trigger;
    review.files = summarizeFiles(await github.pullFiles(owner, repo, number));
    return review;
  } catch (error) {
    logInfo("PR load failed", { repo: `${owner}/${repo}`, pr: number, error: (error as Error).message });
    return null;
  }
}

async function reviewTrigger(
  review: Review,
  viewerLogin: string,
  source: TriggerSource,
  request: github.ReviewRequestEvent | null,
  state: ReviewState,
): Promise<ReviewTrigger | null> {
  if (review.draft && !config.includeDrafts()) {
    state.markSkipped(review.key, review.headSha, "draft");
    return null;
  }
  if (review.author === viewerLogin && !config.allowSelfAuthored()) {
    state.markSkipped(review.key, review.headSha, "self-authored");
    return null;
  }
  if (state.isHandled(review.key, review.headSha)) {
    return rereviewTrigger(review, viewerLogin, request, state);
  }
  if (source === "approval_retry") {
    return { kind: "autonomous_review_authorized" };
  }
  if (source === "blocked_followup") {
    return { kind: "new_commit_after_blocker" };
  }
  if (source === "manual") {
    return { kind: "manual" };
  }
  if (source === "review_request" || review.requestedReviewers.includes(viewerLogin)) {
    return requestTrigger(request);
  }
  return null;
}

async function rereviewTrigger(
  review: Review,
  viewerLogin: string,
  request: github.ReviewRequestEvent | null,
  state: ReviewState,
): Promise<ReviewTrigger | null> {
  const handledAt = state.handledAt(review.key, review.headSha);
  const authorReply = await github.latestAuthorResponse(
    review.owner,
    review.repo,
    review.number,
    review.author,
    viewerLogin,
  );

  let trigger: ReviewTrigger | null = null;
  if (authorReply !== null && isAfter(authorReply.created_at, handledAt)) {
    trigger = authorReply;
  } else if (request !== null && isAfter(request.created_at, handledAt)) {
    trigger = requestTrigger(request);
  }

  if (trigger !== null) {
    logInfo("re-review triggered", {
      repo: `${review.owner}/${review.repo}`,
      pr: review.number,
      handledAt,
      trigger,
    });
  }
  return trigger;
}

function requestTrigger(request: github.ReviewRequestEvent | null): ReviewTrigger {
  return { kind: "review_request", created_at: request?.created_at ?? null };
}

function isAfter(candidate: string | null | undefined, reference: string | null | undefined): boolean {
  if (!candidate || !reference) {
    return false;
  }
  const candidateTime = Date.parse(candidate);
  const referenceTime = Date.parse(reference);
  if (Number.isNaN(candidateTime) || Number.isNaN(referenceTime)) {
    return false;
  }
  return candidateTime > referenceTime;
}

function reviewFromPull(pull: any, owner: string, repo: string): Review {
  const review: Review = {
    owner,
    repo,
    number: pull.number,
    key: "",
    state: pull.state,
    title: pull.title ?? "",
    body: pull.body ?? "",
    url: pull.html_url,
    draft: Boolean(pull.draft),
    author: pull.user?.login ?? null,
    baseRef: pull.base?.ref,
    baseSha: pull.base?.sha,
    headRef: pull.head?.ref,
    headSha: pull.head?.sha,
    headRepo: pull.head?.repo?.full_name ?? null,
    requestedReviewers: (pull.requested_reviewers ?? []).map((reviewer: any) => reviewer.login).filter(Boolean),
    requestedTeams: (pull.requested_teams ?? []).map((team: any) => team.slug).filter(Boolean),
    files: [],
    trigger: null,
  };
  review.key = pullRequestKey(review);
  return review;
}

function summarizeFiles(files: any[]): ChangedFile[] {
  return files.map((file) => ({
    filename: file.filename,
    status: file.status,
    additions: file.additions,
    deletions: file.deletions,
    changes: file.changes,
    patch: summarizePatch(file.patch),
  }));
}

function summarizePatch(patch: string | undefined): string | null {
  if (patch === undefined || patch === null) {
    return null;
  }
  if (patch.length > maximumPatchLength) {
    return `${patch.slice(0, maximumPatchLength)}\n[patch truncated by watcher]`;
  }
  return patch;
}
