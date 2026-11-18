export type FailureScope = "environment" | "review";

export type FailureClassification = {
  scope: FailureScope;
  kind: string;
  retryAt: Date | null;
};

const networkPatterns = [
  /error sending request/,
  /failed to connect/,
  /error connecting to api\.github\.com/,
  /could not resolve host/,
  /enotfound/,
  /network is unreachable/,
  /connection reset/,
  /dns error/,
  /stream disconnected before completion/,
];

const authenticationMarkers = [
  "401 unauthorized",
  "not logged in",
  "refresh token",
  "access token could not be refreshed",
  "sign in again",
];

const monthNames =["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const maximumUsageWaitMs = 8 * 24 * 60 * 60 * 1000;

export function classifyFailure(message: string, now = new Date()): FailureClassification {
  const text = message.toLowerCase();

  if (text.includes("usage limit")) {
    return { scope: "environment", kind: "codex-usage-limit", retryAt: parseUsageLimitRetry(message, now) };
  }
  if (text.includes("codex failed with exit 127")) {
    return { scope: "environment", kind: "codex-missing", retryAt: null };
  }
  if (text.includes("error loading config.toml")) {
    return { scope: "environment", kind: "codex-config", retryAt: null };
  }
  if (authenticationMarkers.some((marker) => text.includes(marker))) {
    return { scope: "environment", kind: "codex-auth", retryAt: null };
  }
  if (networkPatterns.some((pattern) => pattern.test(text))) {
    return { scope: "environment", kind: "network", retryAt: null };
  }
  return { scope: "review", kind: "review-failed", retryAt: null };
}

export function parseUsageLimitRetry(message: string, now = new Date()): Date | null {
  const match = /try again at ([A-Za-z]{3})[a-z]* (\d{1,2})(?:st|nd|rd|th)?,? (\d{4}),? (\d{1,2}):(\d{2}) ?(AM|PM)/i.exec(
    message,
  );
  if (match === null) {
    return null;
  }

  const [, monthText, dayText, yearText, hourText, minuteText, meridiem] = match;
  const month = monthNames.indexOf(monthText.toLowerCase());
  if (month === -1) {
    return null;
  }

  let hour = Number.parseInt(hourText, 10) % 12;
  if (meridiem.toUpperCase() === "PM") {
    hour += 12;
  }

  const retryAt = new Date(
    Number.parseInt(yearText, 10),
    month,
    Number.parseInt(dayText, 10),
    hour,
    Number.parseInt(minuteText, 10),
  );
  const waitMs = retryAt.getTime() - now.getTime();
  if (Number.isNaN(waitMs) || waitMs <= 0 || waitMs > maximumUsageWaitMs) {
    return null;
  }
  return retryAt;
}
