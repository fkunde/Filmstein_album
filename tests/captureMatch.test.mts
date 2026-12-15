import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import {
  readCapture,
  readLocalCapture,
  matchCaptures,
} from "../src/lib/captureMatch.ts";

const shot = {
  time: "2026-12-13T08:15:07",
  serial: "0123456",
  fraction: "012",
  model: "ILCE",
};
const file = { path: "CARD/DSC_1234.ARW", capture: shot };
test("renamed JPEG and TIFF metadata retain leading zeros and the same camera clock", async () => {
  const jpg = await sharp({
    create: { width: 8, height: 8, channels: 3, background: "black" },
  })
    .jpeg()
    .withExif({
      IFD0: { Model: "ILCE" },
      IFD2: {
        DateTimeOriginal: "2026:12:13 08:15:07",
        SubSecTimeOriginal: "012",
        BodySerialNumber: "0123456",
      },
    })
    .toBuffer();
  const tiff = (await sharp(jpg).metadata()).exif!.subarray(6);
  assert.deepEqual(await readCapture(jpg), shot);
  assert.deepEqual(
    await readLocalCapture(new Blob([new Uint8Array(tiff)])),
    shot,
  );
  assert.equal(await readCapture(Buffer.from("no exif")), undefined);
});
test("burst and multi-camera candidates are separated and duplicates never auto-match", () => {
  const other = { path: "b", capture: { ...shot, serial: "different" } };
  const burst = { path: "c", capture: { ...shot, fraction: "123" } };
  assert.equal(matchCaptures([shot], [file, other, burst])[0].match, file.path);
  assert.equal(
    matchCaptures([shot], [file, { ...file, path: "copy" }])[0].match,
    undefined,
  );
  assert.deepEqual(
    matchCaptures([shot, shot], [file]).map((r) => r.match),
    [undefined, undefined],
  );
  assert.equal(
    matchCaptures([{ time: shot.time }], [file])[0].match,
    undefined,
  );
  assert.equal(matchCaptures([undefined], [file])[0].candidates.length, 0);
});
