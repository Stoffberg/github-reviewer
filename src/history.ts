import fs from "node:fs";

export type CodexUsage = {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
};

export type PreviousBlockerStatus = {
  blocker: string;
  status: string;
  note: string;
};

export type HistoryEntry = {
  at: string;
  key: string;
  headSha: string | null;
  verdict: string;
  trigger?: string;
  githubAction?: string;
  retryable?: boolean;
  blockers?: string[];
  previousBlockers?: PreviousBlockerStatus[];
  durationMs?: number;
  usage?: CodexUsage | null;
  failureKind?: string;
  error?: string;
  source?: "migrated";
};

export function appendHistory(file: string, entry: HistoryEntry): void {
  fs.appendFileSync(file, `${JSON.stringify(entry)}\n`);
}

const historyCache = new Map<string, { signature: string; entries: HistoryEntry[] }>();

export function readHistory(file: string): HistoryEntry[] {
  if (!fs.existsSync(file)) {
    return [];
  }

  const stats = fs.statSync(file);
  const signature = `${stats.size}:${stats.mtimeMs}`;
  const cached = historyCache.get(file);
  if (cached !== undefined && cached.signature === signature) {
    return cached.entries;
  }

  const entries = parseHistory(file);
  historyCache.set(file, { signature, entries });
  return entries;
}

function parseHistory(file: string): HistoryEntry[] {
  const entries: HistoryEntry[] = [];
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (line.trim() === "") {
      continue;
    }
    try {
      entries.push(JSON.parse(line) as HistoryEntry);
    } catch {
      continue;
    }
  }
  return entries;
}

export function historyForPullRequest(entries: HistoryEntry[], key: string): HistoryEntry[] {
  return entries
    .filter((entry) => entry.key === key)
    .sort((left, right) => left.at.localeCompare(right.at));
}

export function completedReviews(entries: HistoryEntry[]): HistoryEntry[] {
  return entries.filter((entry) => {
    if (entry.retryable === true) {
      return false;
    }
    return ["approved", "changes_requested", "blocked"].includes(entry.verdict);
  });
}

export function consecutiveChangesRequested(entriesOldestFirst: HistoryEntry[]): number {
  let rounds = 0;

  for (const entry of [...completedReviews(entriesOldestFirst)].reverse()) {
    if (entry.verdict === "approved") {
      break;
    }
    if (entry.verdict === "changes_requested") {
      rounds += 1;
    }
  }
  return rounds;
}
