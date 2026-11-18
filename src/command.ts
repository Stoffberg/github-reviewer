import { spawn } from "node:child_process";

export type CommandResult = {
  status: number;
  stdout: string;
  output: string;
};

export function runCommand(
  command: string,
  args: string[],
  options: { cwd: string; env?: Record<string, string> },
): Promise<CommandResult> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdoutChunks: Buffer[] = [];
    const outputChunks: Buffer[] = [];

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutChunks.push(chunk);
      outputChunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      outputChunks.push(chunk);
    });
    child.on("error", (error) => {
      resolve({ status: 127, stdout: "", output: error.message });
    });
    child.on("close", (code) => {
      resolve({
        status: code ?? 128,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        output: Buffer.concat(outputChunks).toString("utf8"),
      });
    });
  });
}

export function tail(value: string, length = 4_000): string {
  return value.slice(-length);
}
