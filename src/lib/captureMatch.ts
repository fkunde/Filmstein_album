import exifr from "exifr";

export type Capture = {
  time: string;
  serial?: string;
  fraction?: string;
  offset?: string;
  model?: string;
};
export type LocalShot = { path: string; capture: Capture };
const clean = (value: unknown) =>
  typeof value === "string"
    ? value.trim().toUpperCase() || undefined
    : undefined;

// Keep camera time as written. Never substitute filesystem timestamps or upload time.
export async function readCapture(
  data: Uint8Array,
): Promise<Capture | undefined> {
  try {
    const tags = await exifr.parse(data, {
      pick: [0x9003, 0x9291, 0x9011, 0xa431, 0xc62f, 0x110],
      reviveValues: false,
      translateValues: false,
    });
    const date = clean(tags?.DateTimeOriginal)?.match(
      /^(\d{4}):(\d{2}):(\d{2}) (\d\d:\d\d:\d\d)$/,
    );
    if (!date) return;
    const time = date[1] + "-" + date[2] + "-" + date[3] + "T" + date[4];
    if (!Number.isFinite(Date.parse(time))) return;
    const serial = clean(tags.SerialNumber) || clean(tags.CameraSerialNumber);
    const fraction = clean(tags.SubSecTimeOriginal);
    const offset = clean(tags.OffsetTimeOriginal);
    return {
      time,
      model: clean(tags.Model),
      serial:
        serial && !/^(0+|UNKNOWN|N\/A|-+)$/.test(serial) ? serial : undefined,
      fraction: fraction && /^\d{1,9}$/.test(fraction) ? fraction : undefined,
      ...(offset && /^[+-]\d{2}:\d{2}$/.test(offset) ? { offset } : {}),
    };
  } catch {
    return;
  }
}

export async function readLocalCapture(file: Blob) {
  const header = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
  const first = await readCapture(header);
  if (first || file.size <= header.length) return first;
  const extra = new Uint8Array(
    await file.slice(header.length, 524288).arrayBuffer(),
  );
  const bytes = new Uint8Array(header.length + extra.length);
  bytes.set(header);
  bytes.set(extra, header.length);
  return readCapture(bytes);
}

export function matchCaptures(
  shots: (Capture | undefined)[],
  local: LocalShot[],
) {
  const buckets = new Map<string, LocalShot[]>();
  for (const file of local) {
    const time = file.capture.time;
    if (!buckets.has(time)) buckets.set(time, []);
    buckets.get(time)!.push(file);
  }
  const uses = new Map<string, number>();
  const rows = shots.map((shot) => {
    const candidates = shot
      ? (buckets.get(shot.time) ?? []).filter(({ capture: c }) => {
          if (shot.serial && c.serial && shot.serial !== c.serial) return false;
          if (shot.model && c.model && shot.model !== c.model) return false;
          return (
            !shot.fraction ||
            !c.fraction ||
            shot.fraction.startsWith(c.fraction) ||
            c.fraction.startsWith(shot.fraction)
          );
        })
      : [];
    for (const file of candidates)
      uses.set(file.path, (uses.get(file.path) ?? 0) + 1);
    return { shot, candidates };
  });
  return rows.map(({ shot, candidates }) => {
    const file = candidates[0];
    const exact =
      candidates.length === 1 &&
      uses.get(file.path) === 1 &&
      shot?.serial &&
      shot.serial === file.capture.serial &&
      shot.fraction &&
      shot.fraction.length >= 2 &&
      shot.fraction === file.capture.fraction;
    return { candidates, match: exact ? file.path : undefined };
  });
}
