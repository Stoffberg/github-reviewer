import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const toolDirectory = path.resolve(import.meta.dirname, "..");

const defaultCommandPath = [
  path.join(os.homedir(), ".local/bin"),
  "/opt/homebrew/bin",
  "/opt/homebrew/sbin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
].join(":");

function blankToNull(value: string | undefined): string | null {
  const trimmed = (value ?? "").trim();
  if (trimmed === "") {
    return null;
  }
  return trimmed;
}

function readText(name: string, fallback: string): string {
  return blankToNull(process.env[name]) ?? fallback;
}

function requireText(name: string): string {
  const value = blankToNull(process.env[name]);
  if (value === null) {
    throw new Error(`${name} is not set; copy reviewer.env.example to reviewer.env and fill it in`);
  }
  return value;
}

function splitList(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
}

function readList(name: string, fallback: string): string[] {
  return splitList(readText(name, fallback));
}

function requireList(name: string): string[] {
  return splitList(requireText(name));
}

function readBoolean(name: string, fallback: boolean): boolean {
  const value = (process.env[name] ?? "").trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(value)) {
    return true;
  }
  if (["0", "false", "no", "off"].includes(value)) {
    return false;
  }
  return fallback;
}

function readInteger(name: string, fallback: number): number {
  const value = process.env[name] ?? "";
  if (!/^-?\d+$/.test(value)) {
    return fallback;
  }
  return Number.parseInt(value, 10);
}

function stateDirectory(): string {
  return readText("GITHUB_REVIEW_STATE_DIR", path.join(toolDirectory, ".state"));
}

function workspaceRoot(): string {
  return requireText("WORKSPACE_ROOT");
}

function worktreeRoot(): string {
  return readText("CODEX_WORKTREE_ROOT", path.join(workspaceRoot(), ".worktrees", "github-reviewer"));
}

function repoPath(repo: string): string {
  const environmentName = `REPO_PATH_${repo.replaceAll("-", "_").toUpperCase()}`;
  const configuredPath = blankToNull(process.env[environmentName]);
  if (configuredPath !== null) {
    return configuredPath;
  }

  const localPath = path.join(workspaceRoot(), repo);
  if (fs.existsSync(localPath) && fs.statSync(localPath).isDirectory()) {
    return localPath;
  }
  return path.join(worktreeRoot(), "repositories", repo);
}

export const config = {
  owner: () => requireText("GITHUB_OWNER"),
  repos: () => requireList("GITHUB_REPOS"),
  reviewScope: () => "allowlisted_pr_authors",
  reviewAuthors: () => requireList("GITHUB_REVIEW_AUTHORS"),
  reviewProfile: () => readText("GITHUB_REVIEW_PROFILE", "blockers"),
  reviewerLogin: () => requireText("GITHUB_REVIEWER"),

  pollMs: () => readInteger("POLL_MS", 60_000),
  once: () => readBoolean("ONCE", false) || process.argv.includes("--once"),
  dryRun: () => readBoolean("GITHUB_REVIEW_DRY_RUN", false) || process.argv.includes("--dry-run"),
  skipCodex: () => readBoolean("GITHUB_REVIEW_SKIP_CODEX", false),
  includeDrafts: () => readBoolean("GITHUB_REVIEW_INCLUDE_DRAFTS", true),
  allowSelfAuthored: () => readBoolean("GITHUB_REVIEW_ALLOW_SELF_AUTHORED", false),
  excludedPrs: () => readList("GITHUB_REVIEW_EXCLUDED_PRS", ""),
  githubPr: () => blankToNull(process.env.GITHUB_PR),
  logToStdout: () => readBoolean("GITHUB_REVIEW_LOG_STDOUT", false),
  notifications: () => readBoolean("GITHUB_REVIEW_NOTIFY", true),

  maxConcurrentReviews: () => Math.min(Math.max(readInteger("MAX_CONCURRENT_REVIEWS", 3), 1), 3),
  retentionDays: () => readInteger("GITHUB_REVIEW_RETENTION_DAYS", 30),

  stateDirectory,
  stateFile: () => path.join(stateDirectory(), "github-reviews.json"),
  historyFile: () => path.join(stateDirectory(), "history.jsonl"),
  baselinesFile: () => path.join(stateDirectory(), "baselines.jsonl"),
  transcriptsDirectory: () => path.join(stateDirectory(), "transcripts"),
  logFile: () => path.join(stateDirectory(), "logs", "github-reviewer.log"),
  lockFile: () => path.join(stateDirectory(), "supervisor.lock"),
  outputSchemaFile: () => path.join(toolDirectory, "review-output.schema.json"),

  workspaceRoot,
  repoPath,
  reviewConventionsFile: () => readText("GITHUB_REVIEW_CONVENTIONS_FILE", path.join(workspaceRoot(), "review-conventions.md")),
  worktreeRoot,
  wsBin: () => readText("WS_BIN", path.join(os.homedir(), ".local/bin/ws")),
  commandPath: () => readText("COMMAND_PATH", defaultCommandPath),

  codexBin: () => readText("CODEX_BIN", "codex"),
  codexModel: () => readText("CODEX_MODEL", "gpt-6.2-sol"),
  codexReasoningEffort: () => readText("CODEX_REASONING_EFFORT", "high"),
  codexServiceTier: () => readText("CODEX_SERVICE_TIER", "default"),
  codexTimeoutMs: () => readInteger("CODEX_TIMEOUT_MS", 3_600_000),
  agentBrowserBin: () => path.join(toolDirectory, ".runtime/node_modules/.bin/agent-browser"),
};
