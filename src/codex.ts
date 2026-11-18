import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import zlib from "node:zlib";

import { runCommand, tail } from "./command.ts";
import { config } from "./config.ts";
import * as github from "./github.ts";
import type { CodexUsage } from "./history.ts";

export type CodexRun = {
  usage: CodexUsage;
  durationMs: number;
};

export type PreflightResult = { ok: true } | { ok: false; kind: string; detail: string };

const runningCodexProcesses = new Set<ChildProcess>();
const forcedStopDelayMs = 10_000;
const pipeDrainTimeoutMs = 15_000;

function codexEnvironment(): Record<string, string> {
  return {
    PATH: config.commandPath(),
    JIRA_API_TOKEN: process.env.JIRA_API_TOKEN ?? "",
  };
}

function loginShellArguments(args: string[]): string[] {
  return ["-lc", 'exec < /dev/null; "$@"', "codex-runner", config.codexBin(), ...args];
}

export function codexArguments(options: { repoPath: string; outputFile: string; prompt: string; browserSession: string }): string[] {
  return [
    "exec",
    "--json",
    "--ephemeral",
    "--skip-git-repo-check",
    "--ignore-user-config",
    "-m",
    config.codexModel(),
    "--sandbox",
    "danger-full-access",
    "-c",
    'approval_policy="never"',
    "-c",
    'shell_environment_policy.inherit="all"',
    "-c",
    `model_reasoning_effort="${config.codexReasoningEffort()}"`,
    "-c",
    `service_tier="${config.codexServiceTier()}"`,
    "-c",
    'personality="pragmatic"',
    "-c",
    'model_verbosity="low"',
    "-c",
    "tool_output_token_limit=6000",
    "-c",
    "features.context_management.experimental_mode=true",
    "-c",
    `mcp_servers.agent-browser.command=${JSON.stringify(config.agentBrowserBin())}`,
    "-c",
    'mcp_servers.agent-browser.args=["mcp"]',
    "-c",
    `mcp_servers.agent-browser.env={AGENT_BROWSER_SESSION=${JSON.stringify(options.browserSession)}}`,
    "--output-schema",
    config.outputSchemaFile(),
    "-C",
    options.repoPath,
    "-o",
    options.outputFile,
    options.prompt,
  ];
}

export function runCodex(options: {
  repoPath: string;
  outputFile: string;
  prompt: string;
  browserSession: string;
  transcriptFile: string;
}): Promise<CodexRun> {
  const startedAt = Date.now();
  const usage: CodexUsage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 };
  const diagnostics: string[] = [];

  fs.mkdirSync(path.dirname(options.transcriptFile), { recursive: true });
  const transcript = zlib.createGzip();
  transcript.pipe(fs.createWriteStream(options.transcriptFile));

  const child = spawn("/bin/zsh", loginShellArguments(codexArguments(options)), {
    cwd: options.repoPath,
    env: { ...process.env, ...codexEnvironment() },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  runningCodexProcesses.add(child);

  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    transcript.write(`${line}\n`);
    recordEvent(line, usage, diagnostics);
  });
  readline.createInterface({ input: child.stderr }).on("line", (line) => {
    if (line.trim() !== "" && !line.startsWith("Reading additional input from stdin")) {
      diagnostics.push(line);
    }
  });

  return new Promise((resolve, reject) => {
    let timedOut = false;
    let finished = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      stopProcessGroup(child);
    }, config.codexTimeoutMs());

    child.on("exit", (code, signal) => {
      clearTimeout(timeout);
      runningCodexProcesses.delete(child);
      stopProcessGroup(child);

      const finish = () => {
        if (finished) {
          return;
        }
        finished = true;
        transcript.end();
        settle(code, signal);
      };
      child.on("close", finish);
      setTimeout(finish, pipeDrainTimeoutMs).unref();
    });

    const settle = (code: number | null, signal: NodeJS.Signals | null) => {
      if (timedOut) {
        reject(new Error(`Codex timed out after ${config.codexTimeoutMs()}ms`));
        return;
      }
      if (code === 0) {
        resolve({ usage, durationMs: Date.now() - startedAt });
        return;
      }

      const exitDescription = code === null ? `signal ${signal}` : `exit ${code}`;
      reject(new Error(`Codex failed with ${exitDescription}: ${tail(diagnostics.join("\n"), 2_000)}`));
    };
  });
}

function recordEvent(line: string, usage: CodexUsage, diagnostics: string[]): void {
  let event: { type?: string; usage?: Record<string, number>; message?: string; error?: { message?: string } };
  try {
    event = JSON.parse(line);
  } catch {
    if (line.trim() !== "") {
      diagnostics.push(line);
    }
    return;
  }

  if (event.type === "turn.completed" && event.usage) {
    usage.inputTokens += event.usage.input_tokens ?? 0;
    usage.cachedInputTokens += event.usage.cached_input_tokens ?? 0;
    usage.outputTokens += event.usage.output_tokens ?? 0;
    usage.reasoningOutputTokens += event.usage.reasoning_output_tokens ?? 0;
  }
  if (event.type === "error" && event.message) {
    diagnostics.push(event.message);
  }
  if (event.type === "turn.failed" && event.error?.message) {
    diagnostics.push(event.error.message);
  }
}

function stopProcessGroup(child: ChildProcess): void {
  if (child.pid === undefined) {
    return;
  }
  const processGroup = -child.pid;
  try {
    process.kill(processGroup, "SIGTERM");
  } catch {
    return;
  }
  setTimeout(() => {
    try {
      process.kill(processGroup, "SIGKILL");
    } catch {
      return;
    }
  }, forcedStopDelayMs).unref();
}

export function stopAllCodexRuns(): void {
  for (const child of runningCodexProcesses) {
    stopProcessGroup(child);
  }
}

export async function preflight(expectedGithubLogin: string): Promise<PreflightResult> {
  const version = await runCommand("/bin/zsh", loginShellArguments(["--version"]), {
    cwd: config.repoRoot(),
    env: codexEnvironment(),
  });
  if (version.status !== 0) {
    return { ok: false, kind: "codex-missing", detail: tail(version.output, 500) };
  }

  const login = await runCommand("/bin/zsh", loginShellArguments(["login", "status"]), {
    cwd: config.repoRoot(),
    env: codexEnvironment(),
  });
  if (login.status !== 0 || !/logged in/i.test(login.output)) {
    return { ok: false, kind: "codex-auth", detail: tail(login.output, 500) };
  }

  try {
    const githubLogin = await github.viewerLogin();
    if (githubLogin !== expectedGithubLogin) {
      return {
        ok: false,
        kind: "github-account",
        detail: `GitHub token belongs to ${githubLogin}, expected ${expectedGithubLogin}`,
      };
    }
  } catch (error) {
    return { ok: false, kind: "github", detail: tail(String((error as Error).message), 500) };
  }

  return { ok: true };
}
