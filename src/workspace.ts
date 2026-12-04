import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { runCommand, tail, type CommandResult } from "./command.ts";
import { config } from "./config.ts";
import { logInfo } from "./log.ts";
import { safeSegment, shortSha, type Review } from "./pull-request.ts";

export type PreparedWorkspace = {
  worktreePath: string;
  sourceRepoPath: string;
  head: string;
};

const legacyOrReviewWorktreeName = /-pr-\d+-[0-9a-z]+-\d+$/;

export class RepoLocks {
  private tails = new Map<string, Promise<unknown>>();

  run<T>(repoPath: string, work: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(repoPath) ?? Promise.resolve();
    const result = previous.then(() => work());
    this.tails.set(
      repoPath,
      result.catch(() => undefined),
    );
    return result;
  }
}

const repoLocks = new RepoLocks();

export function reviewResourcePrefix(review: { repo: string; number: number }): string {
  return `github-reviewer-${safeSegment(review.repo)}-${review.number}`;
}

export function browserSessionName(worktreePath: string): string {
  return path.basename(worktreePath);
}

function wsGit(cwd: string, args: string[]): Promise<CommandResult> {
  return runCommand(config.wsBin(), ["git", ...args], {
    cwd,
    env: { PATH: config.commandPath(), WORKSPACE_OVERRIDE: config.workspaceRoot() },
  });
}

async function wsGitOrThrow(cwd: string, args: string[]): Promise<string> {
  const result = await wsGit(cwd, args);
  if (result.status !== 0) {
    throw new Error(`ws git ${args.join(" ")} failed: ${tail(result.output)}`);
  }
  return result.stdout;
}

export async function prepareWorkspace(review: Review): Promise<PreparedWorkspace> {
  const configuredRepoPath = config.repoPath(review.repo);

  return repoLocks.run(configuredRepoPath, async () => {
    const sourceRepoPath = await ensureRepository(review, configuredRepoPath);

    await wsGitOrThrow(sourceRepoPath, ["fetch", "--no-prune", "--force", "origin", `pull/${review.number}/head`]);
    const head = (await wsGitOrThrow(sourceRepoPath, ["rev-parse", "FETCH_HEAD"])).trim();

    if (head !== review.headSha) {
      logInfo("PR head advanced; continuing with fetched head", {
        repo: `${review.owner}/${review.repo}`,
        pr: review.number,
        previousHead: review.headSha,
        head,
      });
    }

    const worktreePath = path.join(
      config.worktreeRoot(),
      "active",
      `${safeSegment(review.repo)}-pr-${review.number}-${shortSha(head)}-${Date.now()}`,
    );
    fs.mkdirSync(path.dirname(worktreePath), { recursive: true });
    await wsGitOrThrow(sourceRepoPath, ["worktree", "add", "--detach", worktreePath, head]);

    logInfo("prepared review worktree", {
      repo: `${review.owner}/${review.repo}`,
      pr: review.number,
      head,
      path: worktreePath,
    });
    return { worktreePath, sourceRepoPath, head };
  });
}

async function ensureRepository(review: Review, repoPath: string): Promise<string> {
  if (fs.existsSync(path.join(repoPath, ".git"))) {
    return repoPath;
  }
  if (fs.existsSync(repoPath)) {
    throw new Error(`Local repo path is not a Git checkout: ${repoPath}`);
  }

  fs.mkdirSync(path.dirname(repoPath), { recursive: true });
  const clonePath = `${repoPath}.clone-${Date.now()}`;
  const fullName = `${review.owner}/${review.repo}`;
  const result = await runCommand(
    config.wsBin(),
    ["git", "clone", "--filter=blob:none", `https://github.com/${fullName}.git`, clonePath],
    { cwd: config.workspaceRoot(), env: { PATH: config.commandPath(), WORKSPACE_OVERRIDE: config.workspaceRoot() } },
  );

  if (result.status !== 0) {
    fs.rmSync(clonePath, { recursive: true, force: true });
    throw new Error(`Failed to clone ${fullName}: ${tail(result.output)}`);
  }

  fs.renameSync(clonePath, repoPath);
  logInfo("cloned review repository", { repo: fullName, path: repoPath });
  return repoPath;
}

export async function cleanUpWorkspace(review: Review, workspace: PreparedWorkspace): Promise<void> {
  const details = { repo: `${review.owner}/${review.repo}`, pr: review.number, path: workspace.worktreePath };

  await closeBrowserSession(browserSessionName(workspace.worktreePath));
  await stopProcessesUsingPath(workspace.worktreePath);
  await removeDockerResources(reviewResourcePrefix(review));
  removeTemporaryFiles(reviewResourcePrefix(review));

  await repoLocks.run(workspace.sourceRepoPath, async () => {
    const result = await wsGit(workspace.sourceRepoPath, ["worktree", "remove", "--force", workspace.worktreePath]);
    if (result.status === 0) {
      logInfo("removed review worktree", details);
    } else {
      logInfo("review worktree cleanup failed", { ...details, error: tail(result.output) });
    }
  });
}

export async function sweepLeftoverWorktrees(): Promise<void> {
  const activeDirectory = path.join(config.worktreeRoot(), "active");
  if (!fs.existsSync(activeDirectory)) {
    return;
  }

  for (const name of fs.readdirSync(activeDirectory)) {
    if (!legacyOrReviewWorktreeName.test(name)) {
      continue;
    }

    const worktreePath = path.join(activeDirectory, name);
    const link = worktreeLinkOf(worktreePath);
    if (link === null) {
      logInfo("leftover review directory is not a worktree; left in place", { path: worktreePath });
      continue;
    }

    await closeBrowserSession(name);
    await stopProcessesUsingPath(worktreePath);
    if (!fs.existsSync(link.gitDirectory)) {
      try {
        fs.rmSync(worktreePath, { recursive: true, force: true });
        logInfo("removed orphaned review worktree", { path: worktreePath });
      } catch (error) {
        logInfo("orphaned review worktree removal failed", { path: worktreePath, error: String(error) });
      }
      continue;
    }

    const result = await repoLocks.run(link.sourceRepoPath, () =>
      wsGit(link.sourceRepoPath, ["worktree", "remove", "--force", worktreePath]),
    );
    if (result.status === 0) {
      logInfo("removed leftover review worktree", { path: worktreePath });
    } else {
      logInfo("leftover review worktree removal failed", { path: worktreePath, error: tail(result.output) });
    }
  }
}

export async function sweepLeftoverDockerResources(): Promise<void> {
  await removeDockerResources("github-reviewer-");
}

function worktreeLinkOf(worktreePath: string): { gitDirectory: string; sourceRepoPath: string } | null {
  const gitFile = path.join(worktreePath, ".git");
  if (!fs.existsSync(gitFile) || !fs.statSync(gitFile).isFile()) {
    return null;
  }

  const match = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(gitFile, "utf8"));
  if (match === null) {
    return null;
  }

  const gitDirectory = match[1].trim();
  const marker = `${path.sep}.git${path.sep}worktrees${path.sep}`;
  const markerIndex = gitDirectory.indexOf(marker);
  if (markerIndex === -1) {
    return null;
  }
  return { gitDirectory, sourceRepoPath: gitDirectory.slice(0, markerIndex) };
}

async function closeBrowserSession(sessionName: string): Promise<void> {
  const binary = config.agentBrowserBin();
  if (!fs.existsSync(binary)) {
    return;
  }
  await runCommand(binary, ["close"], {
    cwd: os.tmpdir(),
    env: { PATH: config.commandPath(), AGENT_BROWSER_SESSION: sessionName },
  });
}

async function stopProcessesUsingPath(directory: string): Promise<void> {
  const listing = await runCommand("/usr/sbin/lsof", ["-n", "-d", "cwd", "-F", "pn"], { cwd: "/" });
  const processIds: number[] = [];
  let currentProcessId: number | null = null;

  for (const line of listing.stdout.split("\n")) {
    if (line.startsWith("p")) {
      currentProcessId = Number.parseInt(line.slice(1), 10);
      continue;
    }
    if (!line.startsWith("n") || currentProcessId === null || currentProcessId === process.pid) {
      continue;
    }
    const workingDirectory = line.slice(1);
    if (workingDirectory === directory || workingDirectory.startsWith(`${directory}/`)) {
      processIds.push(currentProcessId);
    }
  }

  for (const processId of processIds) {
    try {
      process.kill(processId, "SIGTERM");
    } catch {
      continue;
    }
  }

  if (processIds.length > 0) {
    logInfo("stopped review processes", { path: directory, processIds });
  }
}

function matchesPrefix(name: string, prefix: string): boolean {
  const normalizedName = name.replace(/^\//, "").toLowerCase();
  const normalizedPrefix = prefix.toLowerCase();
  if (!normalizedName.startsWith(normalizedPrefix)) {
    return false;
  }
  if (normalizedPrefix.endsWith("-")) {
    return true;
  }
  const nextCharacter = normalizedName.charAt(normalizedPrefix.length);
  return nextCharacter === "" || ["-", "_", "."].includes(nextCharacter);
}

async function docker(args: string[]): Promise<CommandResult> {
  return runCommand("docker", args, { cwd: os.tmpdir(), env: { PATH: config.commandPath() } });
}

async function removeDockerResources(prefix: string): Promise<void> {
  const containers = await docker(["ps", "-a", "--format", "{{.ID}} {{.Names}}"]);
  if (containers.status !== 0) {
    return;
  }

  const removed: string[] = [];

  for (const line of containers.stdout.split("\n")) {
    const [id, name] = line.trim().split(/\s+/);
    if (id && name && matchesPrefix(name, prefix)) {
      const result = await docker(["rm", "-f", "-v", id]);
      if (result.status === 0) {
        removed.push(`container:${name}`);
      }
    }
  }

  const volumes = await docker(["volume", "ls", "--format", "{{.Name}}"]);
  for (const name of volumes.stdout.split("\n").map((line) => line.trim())) {
    if (name && matchesPrefix(name, prefix)) {
      const result = await docker(["volume", "rm", "-f", name]);
      if (result.status === 0) {
        removed.push(`volume:${name}`);
      }
    }
  }

  const networks = await docker(["network", "ls", "--format", "{{.Name}}"]);
  for (const name of networks.stdout.split("\n").map((line) => line.trim())) {
    if (name && matchesPrefix(name, prefix)) {
      const result = await docker(["network", "rm", name]);
      if (result.status === 0) {
        removed.push(`network:${name}`);
      }
    }
  }

  if (removed.length > 0) {
    logInfo("removed review docker resources", { prefix, removed });
  }
}

function removeTemporaryFiles(prefix: string): void {
  const directories = new Set([os.tmpdir(), "/tmp"]);
  const removed: string[] = [];

  for (const directory of directories) {
    if (!fs.existsSync(directory)) {
      continue;
    }
    for (const name of fs.readdirSync(directory)) {
      if (!matchesPrefix(name, prefix)) {
        continue;
      }
      const target = path.join(directory, name);
      fs.rmSync(target, { recursive: true, force: true });
      removed.push(target);
    }
  }

  if (removed.length > 0) {
    logInfo("removed review temporary files", { prefix, removed });
  }
}
