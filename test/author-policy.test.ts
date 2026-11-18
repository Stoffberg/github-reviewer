import assert from "node:assert/strict";
import { test } from "node:test";

import { isAuthorAllowed } from "../src/pull-request.ts";

const allowlist = [
  "my-github-login",
  "teammate-one",
  "teammate-two",
  "teammate-three",
  "teammate-four",
  "teammate-five",
  "teammate-six",
  "teammate-seven",
  "teammate-eight",
];

test("allows PRs authored by every configured team member case-insensitively", () => {
  for (const author of allowlist) {
    assert.equal(isAuthorAllowed(author.toUpperCase(), allowlist), true);
  }
});

test("denies PRs authored by users outside the allowlist", () => {
  assert.equal(isAuthorAllowed("teammate-ten", allowlist), false);
  assert.equal(isAuthorAllowed("teammate-nine", allowlist), false);
  assert.equal(isAuthorAllowed("outside-author", allowlist), false);
});

test("denies a missing PR author", () => {
  assert.equal(isAuthorAllowed(null, allowlist), false);
});

test("review requester identity has no effect on author eligibility", () => {
  assert.equal(isAuthorAllowed("teammate-one", allowlist), true);
  assert.equal(isAuthorAllowed("teammate-ten", allowlist), false);
});
