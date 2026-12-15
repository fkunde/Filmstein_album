import chinese from "./zh.json";
import german from "./de.json";
import { cache } from "react";
import { headers, cookies } from "next/headers";
import { language, isLocale } from "./language";
export const getLanguage = cache(async () => {
  const pref = (await cookies()).get("snapflare-lang")?.value;
  const locale = language((await headers()).get("accept-language") || "", pref);
  return { locale, preference: isLocale(pref) ? pref : "auto" };
});
export const getMessages = cache(async () : Promise<Record<string, string>> => {
  const {locale} = await getLanguage();
  if (locale === "en") return {};
  return locale === "de" ? german : chinese;
});
export async function getTranslator(){
  const messages = await getMessages();
  return (key:string) => Object.hasOwn(messages,key) ? messages[key] : key;
}
