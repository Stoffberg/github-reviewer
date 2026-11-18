import assert from "node:assert/strict";
import { test } from "node:test";

import { isAwaitingApproval, isRetryable } from "../src/review-result.ts";

test("recognizes approval holds in the action and cleanup fields", () => {
  assert.equal(
    isAwaitingApproval({
      verdict: "blocked",
      githubAction: "none; approval requested for a REQUEST_CHANGES review and is pending",
    }),
    true,
  );
  assert.equal(
    isAwaitingApproval({
      verdict: "blocked",
      githubAction: "none",
      cleanup: "Approval review awaits the explicit sign-off required by AGENTS.md.",
    }),
    true,
  );
});

test("does not mistake completed reviews or database permissions for approval holds", () => {
  assert.equal(
    isAwaitingApproval({
      verdict: "approved",
      githubAction: "approved",
      validation: ["Previously awaiting user approval"],
    }),
    false,
  );
  assert.equal(
    isAwaitingApproval({
      verdict: "blocked",
      githubAction: "none",
      validation: ["Local database requires an approved migration"],
    }),
    false,
  );
});

test("keeps explicit retryable results in the queue", () => {
  assert.equal(isRetryable({ verdict: "blocked", retryable: true, githubAction: "none" }), true);
});

test("keeps workspace scope failures in the queue when the worker omits retryable", () => {
  assert.equal(
    isRetryable({
      verdict: "blocked",
      githubAction: "none",
      validation: ["ws blocked the required GraphQL review-thread lookup"],
    }),
    true,
  );
  assert.equal(
    isRetryable({
      verdict: "blocked",
      githubAction: "none",
      validation: ["GitHub submission rejected by ws: custom hosts are unsupported"],
    }),
    true,
  );
});

test("keeps completed decisions terminal", () => {
  assert.equal(isRetryable({ verdict: "changes_requested", retryable: false, githubAction: "requested_changes" }), false);
  assert.equal(
    isRetryable({
      verdict: "blocked",
      retryable: false,
      githubAction: "none",
      validation: ["Local database requires an approved migration"],
    }),
    false,
  );
});
