import fs from "node:fs";

export type BaselineCheck = {
  at: string;
  repo: string;
  baseRef: string;
  commit: string;
  command: string;
  outcome: string;
  failures: string[];
};

const nearbyBaselineWindowMs = 48 * 60 * 60 * 1000;
const maximumBaselinesInPrompt = 12;
const maximumFailuresPerCheck = 5;

export function readBaselines(file: string): BaselineCheck[] {
  if (!fs.existsSync(file)) {
    return [];
  }

  const checks: BaselineCheck[] = [];
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (line.trim() === "") {
      continue;
    }
    try {
      checks.push(JSON.parse(line) as BaselineCheck);
    } catch {
      continue;
    }
  }
  return checks;
}

export function recordBaselines(
  file: string,
  context: { repo: string; baseRef: string },
  reported: unknown,
): number {
  if (!Array.isArray(reported)) {
    return 0;
  }

  let recorded = 0;
  for (const item of reported) {
    const commit = typeof item?.commit === "string" ? item.commit.trim() : "";
    const command = typeof item?.command === "string" ? item.command.trim() : "";
    if (!/^[0-9a-f]{7,40}$/.test(commit) || command === "") {
      continue;
    }

    const check: BaselineCheck = {
      at: new Date().toISOString(),
      repo: context.repo,
      baseRef: context.baseRef,
      commit,
      command,
      outcome: item.outcome === "passed" ? "passed" : "failed",
      failures: Array.isArray(item.failures)
        ? item.failures.filter((failure: unknown) => typeof failure === "string").slice(0, 20)
        : [],
    };
    fs.appendFileSync(file, `${JSON.stringify(check)}\n`);
    recorded += 1;
  }
  return recorded;
}

export function relevantBaselines(
  checks: BaselineCheck[],
  review: { repo: string; baseRef: string; baseSha: string },
  now = new Date(),
): { exact: BaselineCheck[]; nearby: BaselineCheck[] } {
  const sameBranch = checks.filter((check) => check.repo === review.repo && check.baseRef === review.baseRef);

  const exact = newestPerCommand(sameBranch.filter((check) => review.baseSha.startsWith(check.commit)));
  const exactCommands = new Set(exact.map((check) => check.command));

  const nearby = newestPerCommand(
    sameBranch.filter((check) => {
      const ageMs = now.getTime() - new Date(check.at).getTime();
      return !review.baseSha.startsWith(check.commit) && ageMs <= nearbyBaselineWindowMs;
    }),
  ).filter((check) => !exactCommands.has(check.command));

  return {
    exact: exact.slice(0, maximumBaselinesInPrompt),
    nearby: nearby.slice(0, Math.max(maximumBaselinesInPrompt - exact.length, 0)),
  };
}

function newestPerCommand(checks: BaselineCheck[]): BaselineCheck[] {
  const newest = new Map<string, BaselineCheck>();
  for (const check of checks) {
    const current = newest.get(check.command);
    if (current === undefined || check.at > current.at) {
      newest.set(check.command, check);
    }
  }
  return [...newest.values()].sort((left, right) => right.at.localeCompare(left.at));
}

export function describeBaseline(check: BaselineCheck): string {
  const failures = check.failures.slice(0, maximumFailuresPerCheck).map((failure) => failure.slice(0, 300));
  const failureText = failures.length > 0 ? `: ${failures.join(" | ")}` : "";
  return `- \`${check.command}\` on ${check.commit.slice(0, 12)} (${check.at.slice(0, 16)}Z): ${check.outcome}${failureText}`;
}

export function pruneBaselines(file: string, maximumAgeMs: number, now = new Date()): void {
  if (!fs.existsSync(file)) {
    return;
  }
  const kept = readBaselines(file).filter((check) => now.getTime() - new Date(check.at).getTime() <= maximumAgeMs);
  const temporaryFile = `${file}.tmp`;
  fs.writeFileSync(temporaryFile, kept.map((check) => `${JSON.stringify(check)}\n`).join(""));
  fs.renameSync(temporaryFile, file);
}
