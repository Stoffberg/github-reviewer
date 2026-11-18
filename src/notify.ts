import { runCommand } from "./command.ts";
import { config } from "./config.ts";
import { logInfo } from "./log.ts";

export async function notify(title: string, message: string): Promise<void> {
  logInfo("notification", { title, message });
  if (!config.notifications()) {
    return;
  }

  const script = `display notification ${appleScriptString(message)} with title ${appleScriptString(title)}`;
  const result = await runCommand("/usr/bin/osascript", ["-e", script], { cwd: "/" });
  if (result.status !== 0) {
    logInfo("notification failed", { error: result.output });
  }
}

function appleScriptString(value: string): string {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}
