/** The gallery already loads live version files. Derive a historical source
 * timestamp from those rows, never from a later rendered preview or edit. */
export function earliestSourceUpload(files: readonly {branch_type?: string | null; created_at?: string | null}[]): string | undefined {
  let earliest: string | undefined;
  let time = Infinity;
  for (const file of files) {
    if (file.branch_type !== "original" && file.branch_type !== "raw") continue;
    const candidate = file.created_at ? Date.parse(file.created_at) : NaN;
    if (Number.isFinite(candidate) && candidate < time) {
      time = candidate;
      earliest = file.created_at!;
    }
  }
  return earliest;
}

type OrderedPhoto = { id: string; fileName: string; sourceName?: string; uploadedAt: string };
const time = (value: string) => {
  const result = Date.parse(value);
  return Number.isFinite(result) ? result : 0;
};

/** Sorting never mutates the incoming polling snapshot. Stable original name
 * and upload time remain unchanged as placeholders become rendered files. */
export function sortGalleryPhotos<T extends OrderedPhoto>(
  photos: readonly T[], key: "date" | "name", direction: "asc" | "desc"
): T[] {
  const mul = direction === "asc" ? 1 : -1;
  return [...photos].sort((a, b) => {
    const difference = key === "name"
      ? (a.sourceName || a.fileName).localeCompare(b.sourceName || b.fileName)
      : time(a.uploadedAt) - time(b.uploadedAt);
    // Polling feeds may reorder equal timestamps/names; keep a deterministic
    // total ordering independent of the current render status or response order.
    return mul * (difference || a.id.localeCompare(b.id));
  });
}
