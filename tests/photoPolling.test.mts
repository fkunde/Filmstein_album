import { test } from "node:test";
import assert from "node:assert/strict";
import {
  changedPhotos,
  nextPoll,
  shortCache,
} from "../src/lib/photoPolling.ts";

test("unchanged album downloads no details; completed, changed, added and removed photos are distinguished", () => {
  const known = Array.from({ length: 209 }, (_, i) => ({
    id: String(i),
    revision: "a",
    processingState: i === 0 ? "processing" : undefined,
  }));
  const rows = known.map((p) => ({
    global_photo_id: p.id,
    updated_at: "a",
    state: p.processingState ?? null,
  }));
  assert.deepEqual(changedPhotos(known, rows), {
    changed: [],
    removed: new Set(),
  });
  rows[0].state = null;
  rows[1].updated_at = "b";
  rows[2].global_photo_id = "new";
  assert.deepEqual(changedPhotos(known, rows), {
    changed: ["0", "1", "new"],
    removed: new Set(["2"]),
  });
});
test("polls back off and stop with stuck photos or consecutive failures", () => {
  let time = 0,
    count = 0;
  while (time < 600000) {
    const delay = nextPoll(0, time, count, 0);
    if (!delay) break;
    time += delay;
    count++;
  }
  assert.ok(count < 20);
  assert.equal(nextPoll(0, 300000, 0, 0), 0);
  assert.equal(nextPoll(0, 20000, 0, 4), 0);
});
test("snapshots deduplicate only matching requests and never cache errors", async () => {
  const get = shortCache<number>(10);
  let n = 0;
  const read = async () => ++n;
  assert.deepEqual(
    await Promise.all([get("a", read), get("a", read), get("b", read)]),
    [1, 1, 2],
  );
  await assert.rejects(
    get("c", async () => {
      throw Error();
    }),
  );
  assert.equal(await get("c", read), 3);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(await get("a", read), 4);
});
