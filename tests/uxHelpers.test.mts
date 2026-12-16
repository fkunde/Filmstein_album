import assert from "node:assert/strict";
import test from "node:test";
import {
  buildActiveFilterChips,
  clampSplitPercent,
  clampZoomOrigin,
  PREVIEW_SHORTCUTS,
} from "../src/lib/uxHelpers.ts";

test("clampSplitPercent clamps extreme and invalid numbers safely", () => {
  assert.equal(clampSplitPercent(-20), 4);
  assert.equal(clampSplitPercent(120), 96);
  assert.equal(clampSplitPercent(48.36), 48.4);
  assert.equal(clampSplitPercent(Number.NaN), 50);
  assert.equal(clampSplitPercent(Number.POSITIVE_INFINITY), 50);
});

test("clampZoomOrigin keeps focal coordinates inside safe bounds", () => {
  assert.deepEqual(clampZoomOrigin(-10, 150), { x: 5, y: 95 });
  assert.deepEqual(clampZoomOrigin(32, 64), { x: 32, y: 64 });
  assert.deepEqual(clampZoomOrigin(Number.NaN, 50), { x: 50, y: 50 });
});

test("buildActiveFilterChips produces ordered dismissible chips for all active criteria", () => {
  const chips = buildActiveFilterChips({
    searchQuery: "  CRX_7460  ",
    colorFilter: ["red", "green"],
    colorNames: { red: "Hero", green: "Client" },
    clientMarkedFilter: true,
    clientMarkedLabel: "Client Tagged",
    ratingFilter: "4",
    ratingLabel: (val) => `${val}★+`,
    versionFilter: "edited",
    versionLabel: () => "Retouched",
  });

  assert.equal(chips.length, 6);
  assert.deepEqual(
    chips.map((c) => [c.kind, c.label]),
    [
      ["search", '"CRX_7460"'],
      ["color", "Hero"],
      ["color", "Client"],
      ["clientMarked", "Client Tagged"],
      ["rating", "4★+"],
      ["version", "Retouched"],
    ]
  );
});

test("buildActiveFilterChips returns empty array when no filters are active", () => {
  const chips = buildActiveFilterChips({
    searchQuery: "   ",
    colorFilter: [],
    colorNames: {},
    clientMarkedFilter: false,
    clientMarkedLabel: "Client Tagged",
    ratingFilter: "all",
    ratingLabel: (val) => val,
    versionFilter: "all",
    versionLabel: (val) => val,
  });

  assert.deepEqual(chips, []);
});

test("PREVIEW_SHORTCUTS covers essential photographer navigation and compare keys", () => {
  const allKeys = PREVIEW_SHORTCUTS.flatMap((s) => s.keys);
  assert.ok(allKeys.includes("\\"));
  assert.ok(allKeys.includes("S"));
  assert.ok(allKeys.includes("Z"));
  assert.ok(allKeys.includes("?"));
  assert.ok(allKeys.includes("Esc"));
});
