import fs from "node:fs";
import path from "node:path";

const maximumLogBytes = 10 * 1024 * 1024;
const rotatedLogFilesKept = 5;

const target: { file: string | null; echo: boolean; size: number } = {
  file: null,
  echo: true,
  size: 0,
};

export function configureLog(options: { file: string | null; echo: boolean }): void {
  target.file = options.file;
  target.echo = options.echo;
  target.size = 0;

  if (options.file !== null) {
    fs.mkdirSync(path.dirname(options.file), { recursive: true });
    if (fs.existsSync(options.file)) {
      target.size = fs.statSync(options.file).size;
    }
  }
}

export function logInfo(message: string, details?: unknown): void {
  const suffix = details === undefined ? "" : ` ${JSON.stringify(sanitize(details))}`;
  const line = `${new Date().toISOString()} ${message}${suffix}\n`;

  if (target.echo) {
    process.stdout.write(line);
  }
  if (target.file !== null) {
    appendToLogFile(target.file, line);
  }
}

function appendToLogFile(file: string, line: string): void {
  const lineBytes = Buffer.byteLength(line);

  try {
    if (target.size + lineBytes > maximumLogBytes) {
      rotateLogFiles(file);
    }
    fs.appendFileSync(file, line);
    target.size += lineBytes;
  } catch (error) {
    process.stderr.write(`log write failed: ${String(error)}\n`);
  }
}

function rotateLogFiles(file: string): void {
  for (let index = rotatedLogFilesKept - 1; index >= 1; index -= 1) {
    const source = `${file}.${index}`;
    if (fs.existsSync(source)) {
      fs.renameSync(source, `${file}.${index + 1}`);
    }
  }
  if (fs.existsSync(file)) {
    fs.renameSync(file, `${file}.1`);
  }
  target.size = 0;
}

function sanitize(value: unknown): unknown {
  if (typeof value === "string") {
    return value
      .replace(/Bearer\s+[A-Za-z0-9_.=-]+/g, "Bearer [redacted]")
      .replace(/gh[opsu]_[A-Za-z0-9_]+/g, "[redacted-github-token]");
  }
  if (Array.isArray(value)) {
    return value.map(sanitize);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, nested]) => [key, sanitize(nested)]));
  }
  return value;
}
