export type PullRequestRef = {
  owner: string;
  repo: string;
  number: number;
};

export type ReviewTrigger = Record<string, unknown> & { kind: string };

export type ChangedFile = {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  patch: string | null;
};

export type Review = PullRequestRef & {
  key: string;
  state: string;
  title: string;
  body: string;
  url: string;
  draft: boolean;
  author: string | null;
  baseRef: string;
  baseSha: string;
  headRef: string;
  headSha: string;
  headRepo: string | null;
  requestedReviewers: string[];
  requestedTeams: string[];
  files: ChangedFile[];
  trigger: ReviewTrigger | null;
};

export function pullRequestKey(ref: PullRequestRef): string {
  return `${ref.owner}/${ref.repo}#${ref.number}`;
}

export function parsePullRequestKey(key: string): PullRequestRef | null {
  const match = /^([^/]+)\/([^#]+)#(\d+)$/.exec(key);
  if (match === null) {
    return null;
  }
  return { owner: match[1], repo: match[2], number: Number.parseInt(match[3], 10) };
}

export function shortSha(sha: string | null | undefined): string {
  if (!sha) {
    return "unknown";
  }
  return sha.slice(0, 12);
}

export function safeSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9_.-]/g, "-");
}

export function isAuthorAllowed(author: string | null | undefined, allowlist: string[]): boolean {
  if (typeof author !== "string") {
    return false;
  }
  const normalizedAuthor = author.trim().toLowerCase();
  return allowlist.some((allowed) => allowed.trim().toLowerCase() === normalizedAuthor);
}
