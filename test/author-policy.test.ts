import assert from "node:assert/strict";
import { test } from "node:test";

import { isAuthorAllowed } from "../src/pull-request.ts";

const allowlist = ["alice-dev", "Bob-Builder", "carol"];

test("allows PRs authored by every configured team member case-insensitively", () => {
  for (const author of allowlist) {
    assert.equal(isAuthorAllowed(author.toUpperCase(), allowlist), true);
  }
});

test("denies PRs authored by users outside the allowlist", () => {
  assert.equal(isAuthorAllowed("dave", allowlist), false);
  assert.equal(isAuthorAllowed("alice-dev-bot", allowlist), false);
});

test("denies a missing PR author", () => {
  assert.equal(isAuthorAllowed(null, allowlist), false);
});

test("review requester identity has no effect on author eligibility", () => {
  assert.equal(isAuthorAllowed("carol", allowlist), true);
  assert.equal(isAuthorAllowed("dave", allowlist), false);
});
