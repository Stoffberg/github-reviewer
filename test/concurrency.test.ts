import assert from "node:assert/strict";
import { test } from "node:test";

import { ReviewPool } from "../src/review-pool.ts";
import { RepoLocks } from "../src/workspace.ts";

function deferred(): { promise: Promise<void>; release: () => void } {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

test("runs three review workers concurrently", async () => {
  const pool = new ReviewPool(3);
  const started: number[] = [];
  const gates = [deferred(), deferred(), deferred()];

  for (const number of [1, 2, 3]) {
    pool.start(`example-org/example-repo#${number}`, async () => {
      started.push(number);
      await gates[number - 1].promise;
    });
  }

  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([...started].sort(), [1, 2, 3]);
  assert.equal(pool.freeSlots(), 0);

  for (const gate of gates) {
    gate.release();
  }
  await pool.idle();
  assert.equal(pool.freeSlots(), 3);
});

test("serializes repository mutations", async () => {
  const locks = new RepoLocks();
  const entered: string[] = [];
  const firstGate = deferred();
  const secondGate = deferred();

  const first = locks.run("/repo", async () => {
    entered.push("first");
    await firstGate.promise;
  });
  const second = locks.run("/repo", async () => {
    entered.push("second");
    await secondGate.promise;
  });

  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(entered, ["first"]);

  firstGate.release();
  await first;
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(entered, ["first", "second"]);

  secondGate.release();
  await second;
});
