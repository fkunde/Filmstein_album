export type Locale = "en" | "de" | "zh";
export function isLocale(value?: string): value is Locale {
  return value === "zh" || value === "en" || value === "de";
}
export function language(header: string, preference?: string): Locale {
  if (isLocale(preference)) return preference;
  const options = header.toLowerCase().split(",").map(entry => {
    const [tag, q = "1"] = entry.trim().split(/;\s*q=/);
    return { code: tag.split("-")[0], weight: Number(q) };
  }).filter(x => x.weight > 0).sort((a,b) => b.weight - a.weight);
  for (const {code} of options) if (isLocale(code)) return code;
  return "en";
}
