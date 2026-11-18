import type { HistoryEntry } from "./history.ts";

function percentile(sortedValues: number[], fraction: number): number {
  if (sortedValues.length === 0) {
    return 0;
  }
  const index = Math.min(Math.floor(sortedValues.length * fraction), sortedValues.length - 1);
  return sortedValues[index];
}

function countBy(entries: HistoryEntry[], select: (entry: HistoryEntry) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const entry of entries) {
    const key = select(entry);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

export function summarizeHistory(entries: HistoryEntry[], days: number, now = new Date()): string {
  const since = new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
  const recent = entries.filter((entry) => entry.at >= since && entry.source !== "migrated");
  const reviews = recent.filter((entry) => entry.verdict !== "failed");
  const failures = recent.filter((entry) => entry.verdict === "failed");

  const minutes = reviews
    .map((entry) => entry.durationMs)
    .filter((value): value is number => typeof value === "number")
    .map((value) => value / 60_000)
    .sort((left, right) => left - right);

  let inputTokens = 0;
  let cachedInputTokens = 0;
  let outputTokens = 0;
  for (const entry of reviews) {
    inputTokens += entry.usage?.inputTokens ?? 0;
    cachedInputTokens += entry.usage?.cachedInputTokens ?? 0;
    outputTokens += entry.usage?.outputTokens ?? 0;
  }

  const reviewCount = Math.max(reviews.length, 1);
  const lines = [
    `Last ${days} days (since ${since.slice(0, 10)})`,
    `Reviews: ${reviews.length} across ${new Set(reviews.map((entry) => entry.key)).size} PRs`,
    `Verdicts: ${JSON.stringify(countBy(reviews, (entry) => entry.verdict))}`,
    `Duration minutes: median ${percentile(minutes, 0.5).toFixed(1)}, p90 ${percentile(minutes, 0.9).toFixed(1)}, max ${(minutes.at(-1) ?? 0).toFixed(1)}`,
    `Tokens: input ${inputTokens.toLocaleString()} (cached ${cachedInputTokens.toLocaleString()}), output ${outputTokens.toLocaleString()}`,
    `Tokens per review: input ${Math.round(inputTokens / reviewCount).toLocaleString()}, output ${Math.round(outputTokens / reviewCount).toLocaleString()}`,
    `Failures: ${failures.length} ${JSON.stringify(countBy(failures, (entry) => entry.failureKind ?? "unknown"))}`,
  ];
  return lines.join("\n");
}
