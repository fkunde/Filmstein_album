export type ActiveFilterChip = {
  id: string;
  kind: "search" | "color" | "clientMarked" | "rating" | "version" | "publish" | "aiCull";
  label: string;
  value?: string;
};

export function clampSplitPercent(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.max(4, Math.min(96, Math.round(value * 10) / 10));
}

export function clampZoomOrigin(xPercent: number, yPercent: number): { x: number; y: number } {
  const x = Number.isFinite(xPercent) ? Math.max(5, Math.min(95, xPercent)) : 50;
  const y = Number.isFinite(yPercent) ? Math.max(5, Math.min(95, yPercent)) : 50;
  return { x, y };
}

export function buildActiveFilterChips(params: {
  searchQuery: string;
  colorFilter: string[];
  colorNames: Record<string, string>;
  clientMarkedFilter: boolean;
  clientMarkedLabel: string;
  ratingFilter: string;
  ratingLabel: (val: string) => string;
  versionFilter: string;
  versionLabel: (val: string) => string;
  aiCullFilter?: string;
  aiCullLabel?: (val: string) => string;
}): ActiveFilterChip[] {
  const chips: ActiveFilterChip[] = [];
  const q = params.searchQuery.trim();
  if (q) {
    chips.push({ id: "search", kind: "search", label: `"${q}"` });
  }
  for (const color of params.colorFilter) {
    chips.push({
      id: `color:${color}`,
      kind: "color",
      value: color,
      label: params.colorNames[color] || color,
    });
  }
  if (params.clientMarkedFilter) {
    chips.push({
      id: "clientMarked",
      kind: "clientMarked",
      label: params.clientMarkedLabel,
    });
  }
  if (params.ratingFilter && params.ratingFilter !== "all") {
    chips.push({
      id: "rating",
      kind: "rating",
      value: params.ratingFilter,
      label: params.ratingLabel(params.ratingFilter),
    });
  }
  if (params.versionFilter && params.versionFilter !== "all") {
    chips.push({
      id: "version",
      kind: "version",
      value: params.versionFilter,
      label: params.versionLabel(params.versionFilter),
    });
  }
  if (params.aiCullFilter && params.aiCullFilter !== "all" && params.aiCullLabel) {
    chips.push({
      id: `aiCull:${params.aiCullFilter}`,
      kind: "aiCull",
      value: params.aiCullFilter,
      label: params.aiCullLabel(params.aiCullFilter),
    });
  }
  return chips;
}

export const PREVIEW_SHORTCUTS: ReadonlyArray<{
  keys: string[];
  labelKey: string;
  adminOnly?: boolean;
  compareOnly?: boolean;
}> = [
  { keys: ["←", "→"], labelKey: "Previous / Next photo" },
  { keys: ["Z"], labelKey: "Toggle 1:1 focus zoom" },
  { keys: ["\\"], labelKey: "Hold to compare original", compareOnly: true },
  { keys: ["S"], labelKey: "Toggle split-screen compare", compareOnly: true },
  { keys: ["P"], labelKey: "Publish / Unpublish photo", adminOnly: true },
  { keys: ["0–5"], labelKey: "Set star rating", adminOnly: true },
  { keys: ["6–9"], labelKey: "Toggle color label", adminOnly: true },
  { keys: ["I"], labelKey: "Toggle photo details" },
  { keys: ["?"], labelKey: "Show keyboard shortcuts" },
  { keys: ["Esc"], labelKey: "Close panel or preview" },
];
