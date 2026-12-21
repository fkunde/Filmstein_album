import assert from "node:assert/strict";
import { test } from "node:test";
import { listenForAlbumFileDrops } from "../src/lib/albumFileDrop.ts";

function fixture() {
  const page = Object.assign(new EventTarget(), { innerWidth: 1200, innerHeight: 800 });
  const dragStates: boolean[] = [];
  const received: File[][] = [];
  let available = true;
  const cleanup = listenForAlbumFileDrops(page as unknown as Window, {
    canOpenUpload: () => available,
    onDragState: (dragging) => dragStates.push(dragging),
    onFiles: (files) => received.push(files),
  });
  const fire = (type: string, attrs: Record<string, unknown> = {}) => {
    const event = Object.assign(new Event(type, { cancelable: true }), attrs);
    page.dispatchEvent(event);
    return event;
  };
  return { fire, cleanup, dragStates, received, unavailable: () => { available = false; } };
}

const transfer = (types: string[], files: File[] = [], items: { kind: string }[] = []) =>
  ({ types, files, items, dropEffect: "none" });
const photo = new File(["photo"], "capture.jpg", { type: "image/jpeg" });

test("external drag activates the page in protected FileList mode and queues the drop once", () => {
  const page = fixture();
  const hover = transfer(["Files"]);
  assert.ok(page.fire("dragover", { dataTransfer: hover }).defaultPrevented);
  assert.equal(hover.dropEffect, "copy");
  assert.deepEqual(page.dragStates, [true]);
  const files = transfer(["Files"], [photo]);
  assert.ok(page.fire("drop", { dataTransfer: files }).defaultPrevented);
  assert.ok(page.fire("drop", { dataTransfer: files }).defaultPrevented);
  assert.deepEqual(page.received, [[photo]]);
  assert.deepEqual(page.dragStates, [true, false]);
  page.cleanup();
});

test("internal navigation or album reorder payloads are not intercepted", () => {
  const page = fixture();
  const internal = transfer(["text/plain", "application/x-snapflare-album"]);
  assert.equal(page.fire("dragover", { dataTransfer: internal }).defaultPrevented, false);
  assert.equal(page.fire("drop", { dataTransfer: internal }).defaultPrevented, false);
  assert.deepEqual(page.dragStates, []);
  assert.deepEqual(page.received, []);
  page.cleanup();
});

test("busy or dialog state blocks navigation without consuming the dialog's files", () => {
  const page = fixture();
  page.unavailable();
  const files = transfer(["Files"], [photo]);
  files.dropEffect = "copy";
  assert.ok(page.fire("dragover", { dataTransfer: files }).defaultPrevented);
  assert.equal(files.dropEffect, "copy");
  assert.ok(page.fire("drop", { dataTransfer: files }).defaultPrevented);
  assert.deepEqual(page.received, []);
  assert.deepEqual(page.dragStates, []);
  page.cleanup();
});

test("moving between descendants keeps the overlay; leaving the viewport and unmounting reset it", () => {
  const page = fixture();
  const hover = transfer([], [], [{ kind: "file" }]);
  page.fire("dragover", { dataTransfer: hover });
  page.fire("dragleave", { relatedTarget: {}, clientX: 200, clientY: 400 });
  assert.deepEqual(page.dragStates, [true]);
  page.fire("dragleave", { relatedTarget: null, clientX: 1200, clientY: 400 });
  assert.deepEqual(page.dragStates, [true, false]);
  page.cleanup();
  assert.equal(page.fire("drop", { dataTransfer: transfer(["Files"], [photo]) }).defaultPrevented, false);
});
