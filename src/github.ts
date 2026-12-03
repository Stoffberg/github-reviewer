import { runCommand, tail } from "./command.ts";
import { config } from "./config.ts";

type Json = any;

export type SearchResult = {
  owner: string;
  repo: string;
  number: number;
  author: string | null;
};

export type ReviewRequestEvent = { created_at: string | null };

export type AuthorResponse = {
  kind: "author_reply";
  response_type: string;
  created_at: string;
  reply_id: number;
  reply_url: string;
  reply_body: string;
  thread_id?: number;
  reviewer_comment_url?: string;
  reviewer_comment_body?: string;
};

function wsEnvironment(): Record<string, string> {
  return { PATH: config.commandPath(), WORKSPACE_OVERRIDE: config.workspaceRoot() };
}

async function wsJson(args: string[]): Promise<Json> {
  const result = await runCommand(config.wsBin(), args, { cwd: config.workspaceRoot(), env: wsEnvironment() });
  if (result.status !== 0) {
    throw new Error(`ws ${args.join(" ")} failed: ${tail(result.output)}`);
  }

  const text = result.stdout.trim();
  if (text === "") {
    return {};
  }
  return JSON.parse(text);
}

function encodeSegment(value: string): string {
  return encodeURIComponent(value);
}

function repositoryPath(owner: string, repo: string): string {
  return `/repos/${encodeSegment(owner)}/${encodeSegment(repo)}`;
}

export async function viewerLogin(): Promise<string> {
  const context = await wsJson(["context", "--pretty"]);
  const login = context.GITHUB_ACCOUNT;
  if (typeof login !== "string" || login === "") {
    throw new Error("Workspace has no GitHub account");
  }
  return login;
}

export async function request(method: string, requestPath: string, body?: Record<string, string>): Promise<Json> {
  const url = new URL(requestPath, "https://api.github.invalid");
  const endpoint = url.pathname.replace(/^\/+/, "");

  if (!endpoint.startsWith("repos/")) {
    throw new Error(`GitHub API endpoint is not repository-scoped: ${requestPath}`);
  }

  const queryFields = [...url.searchParams].flatMap(([key, value]) => ["-f", `${key}=${value}`]);
  const bodyFields = Object.entries(body ?? {}).flatMap(([key, value]) => ["-f", `${key}=${value}`]);

  return wsJson(["gh", "api", endpoint, "--method", method.toUpperCase(), ...queryFields, ...bodyFields]);
}

export function pull(owner: string, repo: string, number: number): Promise<Json> {
  return request("get", `${repositoryPath(owner, repo)}/pulls/${number}`);
}

export function pullFiles(owner: string, repo: string, number: number): Promise<Json[]> {
  return request("get", `${repositoryPath(owner, repo)}/pulls/${number}/files?per_page=100`);
}

export function searchReviewRequests(owner: string, reviewerLogin: string): Promise<SearchResult[]> {
  return searchPullRequests(["--review-requested", reviewerLogin, "--owner", owner, "--state", "open"]);
}

export function searchBlockedReviews(owner: string, reviewerLogin: string): Promise<SearchResult[]> {
  return searchPullRequests([
    "--review",
    "changes_requested",
    "--reviewed-by",
    reviewerLogin,
    "--owner",
    owner,
    "--state",
    "open",
  ]);
}

async function searchPullRequests(filters: string[]): Promise<SearchResult[]> {
  const items = await wsJson(["gh", "search", "prs", ...filters, "--json", "repository,number,author", "--limit", "1000"]);
  if (!Array.isArray(items)) {
    return [];
  }

  return items.map((item: Json) => {
    const nameWithOwner = String(item.repository?.nameWithOwner ?? "");
    const repo = nameWithOwner.split("/").at(-1) ?? "";
    return {
      owner: config.owner(),
      repo,
      number: item.number,
      author: typeof item.author?.login === "string" ? item.author.login : null,
    };
  });
}

async function fetchAllPages(basePath: string): Promise<Json[]> {
  const found: Json[] = [];
  for (let page = 1; ; page += 1) {
    const items = await request("get", `${basePath}?per_page=100&page=${page}`);
    found.push(...items);
    if (items.length !== 100) {
      return found;
    }
  }
}

function newestByCreatedAt<T extends { created_at?: string | null }>(items: T[]): T | null {
  let newest: T | null = null;
  for (const item of items) {
    if (newest === null || (item.created_at ?? "") > (newest.created_at ?? "")) {
      newest = item;
    }
  }
  return newest;
}

function normalizeLogin(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return String(value).trim().toLowerCase();
}

export async function latestReviewRequest(
  owner: string,
  repo: string,
  number: number,
  reviewerLogin: string,
): Promise<ReviewRequestEvent | null> {
  const events = await fetchAllPages(`${repositoryPath(owner, repo)}/issues/${number}/timeline`);
  const reviewer = normalizeLogin(reviewerLogin);
  const requests = events.filter(
    (event) => event.event === "review_requested" && normalizeLogin(event.requested_reviewer?.login) === reviewer,
  );

  const newest = newestByCreatedAt(requests);
  if (newest === null) {
    return null;
  }
  return { created_at: newest.created_at ?? null };
}

export async function latestAuthorResponse(
  owner: string,
  repo: string,
  number: number,
  authorLogin: string | null,
  reviewerLogin: string,
): Promise<AuthorResponse | null> {
  const responses = [
    await latestAuthorReplyToReviewer(owner, repo, number, authorLogin, reviewerLogin),
    await latestAuthorIssueComment(owner, repo, number, authorLogin),
  ].filter((response): response is AuthorResponse => response !== null);

  return newestByCreatedAt(responses);
}

async function latestAuthorReplyToReviewer(
  owner: string,
  repo: string,
  number: number,
  authorLogin: string | null,
  reviewerLogin: string,
): Promise<AuthorResponse | null> {
  const comments = await fetchAllPages(`${repositoryPath(owner, repo)}/pulls/${number}/comments`);
  const commentsById = new Map<number, Json>(comments.map((comment) => [comment.id, comment]));

  const replies = comments.filter((comment) => {
    if (comment.user?.login !== authorLogin) {
      return false;
    }
    if (typeof comment.in_reply_to_id !== "number") {
      return false;
    }
    return commentsById.get(comment.in_reply_to_id)?.user?.login === reviewerLogin;
  });

  const reply = newestByCreatedAt(replies);
  if (reply === null) {
    return null;
  }

  const original = commentsById.get(reply.in_reply_to_id) ?? {};
  return {
    kind: "author_reply",
    response_type: "inline_review_reply",
    created_at: reply.created_at,
    reply_id: reply.id,
    reply_url: reply.html_url,
    reply_body: reply.body ?? "",
    thread_id: original.id,
    reviewer_comment_url: original.html_url,
    reviewer_comment_body: original.body ?? "",
  };
}

async function latestAuthorIssueComment(
  owner: string,
  repo: string,
  number: number,
  authorLogin: string | null,
): Promise<AuthorResponse | null> {
  const comments = await fetchAllPages(`${repositoryPath(owner, repo)}/issues/${number}/comments`);
  const comment = newestByCreatedAt(comments.filter((item) => item.user?.login === authorLogin));
  if (comment === null) {
    return null;
  }

  return {
    kind: "author_reply",
    response_type: "pull_request_comment",
    created_at: comment.created_at,
    reply_id: comment.id,
    reply_url: comment.html_url,
    reply_body: comment.body ?? "",
  };
}

export function addIssueReaction(owner: string, repo: string, number: number, content: string): Promise<Json> {
  return request("post", `${repositoryPath(owner, repo)}/issues/${number}/reactions`, { content });
}

export function issueReactions(owner: string, repo: string, number: number): Promise<Json[]> {
  return request("get", `${repositoryPath(owner, repo)}/issues/${number}/reactions?per_page=100`);
}

export function deleteIssueReaction(owner: string, repo: string, number: number, reactionId: number): Promise<Json> {
  return request("delete", `${repositoryPath(owner, repo)}/issues/${number}/reactions/${reactionId}`);
}
