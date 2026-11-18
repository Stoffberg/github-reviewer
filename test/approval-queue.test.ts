import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { configureLog } from "../src/log.ts";
import { ReviewState } from "../src/state.ts";

test("recovers persisted approval holds without replaying a later completed review", () => {
  configureLog({ file: null, echo: false });
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "reviewer-state-"));
  const stateFile = path.join(directory, "github-reviews.json");
  const historyFile = path.join(directory, "history.jsonl");

  const pending = {
    at: "2026-09-28T12:00:00Z",
    result: {
      verdict: "blocked",
      githubAction: "none",
      cleanup: "Approval review awaits the explicit sign-off required by AGENTS.md.",
    },
  };
  const completed = {
    at: "2026-09-28T13:00:00Z",
    result: { verdict: "approved", githubAction: "approved" },
  };

  fs.writeFileSync(
    stateFile,
    JSON.stringify({
      handled: {
        "owner/repo#1@head": pending,
        "owner/repo#2@old": pending,
        "owner/repo#2@new": completed,
      },
    }),
  );

  try {
    const state = new ReviewState(stateFile, historyFile);

    assert.equal(state.isHandled("owner/repo#1", "head"), false);
    assert.equal(state.isHandled("owner/repo#2", "new"), true);
    assert.deepEqual(state.pendingApprovalRefs(), [{ owner: "owner", repo: "repo", number: 1 }]);

    state.markHandled("owner/repo#1", "head", completed.result);

    assert.equal(state.isHandled("owner/repo#1", "head"), true);
    assert.deepEqual(state.pendingApprovalRefs(), []);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
