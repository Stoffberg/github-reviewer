export type ReviewResult = Record<string, unknown> & {
  verdict?: string;
  retryable?: boolean;
  githubAction?: string;
  reviewedHead?: string;
  blockers?: string[];
};

const approvalHoldMarkers = [
  "awaits the explicit sign-off",
  "awaiting user approval",
  "awaiting your approval",
  "awaiting explicit approval",
  "waiting for user approval",
  "waiting for your approval",
  "pending user approval",
  "approval requested for a",
  "approval is pending",
];

const workspaceBlockMarkers = [
  "ws blocked",
  "workspace scope",
  "scope rejection",
  "outside workspace scope",
  "github submission rejected by ws",
  "graphql review-thread lookup",
];

export function parseReviewResult(raw: string): ReviewResult {
  const direct = decodeObject(raw);
  if (direct !== null) {
    return direct;
  }

  const fenced = decodeObject(lastFencedJson(raw));
  if (fenced !== null) {
    return fenced;
  }

  return { verdict: "completed", summary: raw };
}

function decodeObject(raw: string | null): ReviewResult | null {
  if (raw === null) {
    return null;
  }
  try {
    const value: unknown = JSON.parse(raw);
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      return value as ReviewResult;
    }
    return null;
  } catch {
    return null;
  }
}

function lastFencedJson(raw: string): string | null {
  const matches = [...raw.matchAll(/```json\s*([\s\S]*?)\s*```/g)];
  const last = matches.at(-1);
  if (last === undefined) {
    return null;
  }
  return last[1];
}

export function isRetryable(result: ReviewResult): boolean {
  if (result.retryable === true) {
    return true;
  }
  if (result.verdict !== "blocked" || result.githubAction !== "none") {
    return false;
  }
  return containsAnyMarker(result, workspaceBlockMarkers);
}

export function isAwaitingApproval(result: ReviewResult | null | undefined): boolean {
  if (!result || result.verdict !== "blocked" || typeof result.githubAction !== "string") {
    return false;
  }
  if (!result.githubAction.toLowerCase().startsWith("none")) {
    return false;
  }
  return containsAnyMarker(result, approvalHoldMarkers);
}

export function isBlockedResult(result: ReviewResult | null | undefined): boolean {
  return result?.verdict === "changes_requested" || result?.verdict === "blocked";
}

function containsAnyMarker(result: ReviewResult, markers: string[]): boolean {
  return collectStrings(result).some((value) => {
    const normalized = value.toLowerCase();
    return markers.some((marker) => normalized.includes(marker));
  });
}

function collectStrings(value: unknown): string[] {
  if (typeof value === "string") {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap(collectStrings);
  }
  if (value !== null && typeof value === "object") {
    return Object.values(value).flatMap(collectStrings);
  }
  return [];
}
