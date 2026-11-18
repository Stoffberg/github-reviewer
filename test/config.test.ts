import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { config } from "../src/config.ts";

const previous = process.env.MAX_CONCURRENT_REVIEWS;

afterEach(() => {
  if (previous === undefined) {
    delete process.env.MAX_CONCURRENT_REVIEWS;
  } else {
    process.env.MAX_CONCURRENT_REVIEWS = previous;
  }
});

test("caps review workers between one and three", () => {
  process.env.MAX_CONCURRENT_REVIEWS = "99";
  assert.equal(config.maxConcurrentReviews(), 3);

  process.env.MAX_CONCURRENT_REVIEWS = "0";
  assert.equal(config.maxConcurrentReviews(), 1);

  process.env.MAX_CONCURRENT_REVIEWS = "2";
  assert.equal(config.maxConcurrentReviews(), 2);
});
