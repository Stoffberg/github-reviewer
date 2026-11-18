import fs from "node:fs";
import path from "node:path";

import { pruneBaselines } from "./baselines.ts";
import { config } from "./config.ts";
import { logInfo } from "./log.ts";

const reviewArtifactName = /^github-review-(?:prompt-)?.+\.(?:json|txt)$/;
const transcriptName = /\.jsonl\.gz$/;
const baselineRetentionMs = 14 * 24 * 60 * 60 * 1000;

export function pruneOldArtifacts(now = new Date()): void {
  const maximumAgeMs = config.retentionDays() * 24 * 60 * 60 * 1000;
  let removed = 0;

  removed += removeOldFiles(config.stateDirectory(), reviewArtifactName, maximumAgeMs, now);
  removed += removeOldFiles(config.transcriptsDirectory(), transcriptName, maximumAgeMs, now);
  pruneBaselines(config.baselinesFile(), baselineRetentionMs, now);

  logInfo("pruned old review artifacts", { removed, retentionDays: config.retentionDays() });
}

function removeOldFiles(directory: string, pattern: RegExp, maximumAgeMs: number, now: Date): number {
  if (!fs.existsSync(directory)) {
    return 0;
  }

  let removed = 0;
  for (const name of fs.readdirSync(directory)) {
    if (!pattern.test(name)) {
      continue;
    }
    const file = path.join(directory, name);
    const stats = fs.statSync(file);
    if (stats.isFile() && now.getTime() - stats.mtimeMs > maximumAgeMs) {
      fs.rmSync(file);
      removed += 1;
    }
  }
  return removed;
}

export function acquireSupervisorLock(): boolean {
  const lockFile = config.lockFile();
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });

  if (fs.existsSync(lockFile)) {
    const owner = Number.parseInt(fs.readFileSync(lockFile, "utf8").trim(), 10);
    if (Number.isInteger(owner) && owner !== process.pid && isProcessAlive(owner)) {
      return false;
    }
  }

  fs.writeFileSync(lockFile, String(process.pid));
  return true;
}

export function releaseSupervisorLock(): void {
  const lockFile = config.lockFile();
  if (!fs.existsSync(lockFile)) {
    return;
  }
  if (fs.readFileSync(lockFile, "utf8").trim() === String(process.pid)) {
    fs.rmSync(lockFile);
  }
}

function isProcessAlive(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch {
    return false;
  }
}
