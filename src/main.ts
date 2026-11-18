import { stopAllCodexRuns } from "./codex.ts";
import { config } from "./config.ts";
import { readHistory } from "./history.ts";
import { configureLog, logInfo } from "./log.ts";
import { acquireSupervisorLock, releaseSupervisorLock } from "./maintenance.ts";
import { summarizeHistory } from "./stats.ts";
import { ReviewState } from "./state.ts";
import { Supervisor } from "./supervisor.ts";
import { sweepLeftoverDockerResources, sweepLeftoverWorktrees } from "./workspace.ts";

function optionValue(name: string): string | null {
  const index = process.argv.indexOf(name);
  if (index === -1) {
    return null;
  }
  return process.argv[index + 1] ?? "";
}

function printStats(): void {
  const days = Number.parseInt(optionValue("--stats") || "30", 10);
  process.stdout.write(`${summarizeHistory(readHistory(config.historyFile()), days)}\n`);
}

async function runSupervisor(): Promise<void> {
  const once = config.once();
  configureLog({ file: config.logFile(), echo: once || config.logToStdout() });

  if (!acquireSupervisorLock()) {
    logInfo("another github reviewer supervisor is running; exiting");
    process.exit(1);
  }
  const ownsMaintenance = !once;

  const shutdown = (signal: string) => {
    logInfo("stopping github reviewer", { signal });
    stopAllCodexRuns();
    releaseSupervisorLock();
    process.exit(143);
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  const state = new ReviewState(config.stateFile(), config.historyFile());
  const viewerLogin = config.reviewerLogin();

  if (ownsMaintenance) {
    await sweepLeftoverWorktrees();
    await sweepLeftoverDockerResources();
  }

  logInfo("watching GitHub PRs", {
    owner: config.owner(),
    manualRepos: config.repos(),
    viewer: viewerLogin,
    scope: config.reviewScope(),
    authors: config.reviewAuthors(),
    profile: config.reviewProfile(),
    dryRun: config.dryRun(),
    skipCodex: config.skipCodex(),
    workers: config.maxConcurrentReviews(),
    pollMs: config.pollMs(),
  });

  const supervisor = new Supervisor({ state, viewerLogin, ownsMaintenance });
  try {
    await supervisor.run();
  } finally {
    releaseSupervisorLock();
  }
}

async function main(): Promise<void> {
  if (process.argv.includes("--stats")) {
    printStats();
    return;
  }

  await runSupervisor();
}

await main();
