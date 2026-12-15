"use client";
import { createContext, useContext, useMemo, useId, useRef, useEffect, type ReactNode } from "react";
import { Globe2, ChevronDown, Check, Monitor } from "lucide-react";
import styles from "./picker.module.css";
import type { Locale } from "./language";
const LanguageContext = createContext({
  locale:"en" as Locale, preference:"auto", translate:(key:string) => key,
});
export function LanguageProvider({children,locale,preference,messages}:{
  children:ReactNode;locale:Locale;preference:string;messages:Record<string,string>
}){
  const value = useMemo(() => ({locale,preference,translate:(key:string) =>
    Object.hasOwn(messages,key) ? messages[key] : key}), [locale,preference,messages]);
  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}
export function useLocale(){return useContext(LanguageContext).locale}
export function useTranslator(){return useContext(LanguageContext).translate}

const languages = { zh: "简体中文", en: "English", de: "Deutsch" };
const choices = ["auto", "zh", "en", "de"] as const;

function saveLanguage(choice: typeof choices[number]) {
    document.cookie = "snapflare-lang=" + choice + "; Path=/; Max-Age=" +
      (choice === "auto" ? 0 : 31536000) + "; SameSite=Lax";
}

export function LanguagePicker() {
  const { locale, preference } = useContext(LanguageContext);
  const title = { en: "Language", zh: "语言", de: "Sprache" }[locale];
  const system = { en: "System default", zh: "跟随系统", de: "Systemsprache" }[locale];
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const menu = panel.current!;
    const anchor = button.current!;
    function position() {
      if (!menu.matches(":popover-open")) return;
      const rect = anchor.getBoundingClientRect();
      const { offsetWidth: width, offsetHeight: height } = menu;
      const top = rect.bottom + height + 16 <= innerHeight ? rect.bottom + 8 : rect.top - height - 8;
      menu.style.left = Math.max(10, Math.min(rect.right - width, innerWidth - width - 10)) + "px";
      menu.style.top = Math.max(8, top) + "px";
    }
    function onToggle() {
      if (menu.matches(":popover-open")) {
        position();
        menu.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({preventScroll:true});
      }
    }
    menu.addEventListener("toggle", onToggle);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      menu.removeEventListener("toggle", onToggle);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, []);

  function choose(choice: typeof choices[number]) {
    panel.current?.hidePopover();
    button.current?.focus();
    if (choice === preference) return;
    saveLanguage(choice);
    window.location.reload();
  }

  return <div className={styles.picker}>
    <button ref={button} className={styles.trigger} popoverTarget={id}
      type="button" aria-label={title+" · "+languages[locale]}>
      <Globe2 size={17} aria-hidden="true"/>
      {locale === "zh" ? "中文" : locale.toUpperCase()}
      <ChevronDown size={14} aria-hidden="true"/>
    </button>
    <div ref={panel} id={id} popover="auto" className={styles.panel} role="group" aria-label={title}
      onBlur={e => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && e.relatedTarget !== button.current)
          e.currentTarget.hidePopover();
      }}
      onKeyDown={e => {
        if (!["ArrowDown","ArrowUp","Home","End"].includes(e.key)) return;
        e.preventDefault();
        const items = Array.from(e.currentTarget.querySelectorAll("button"));
        const index = items.indexOf(e.target as HTMLButtonElement);
        const next = e.key === "Home" ? 0 : e.key === "End" ? items.length-1 :
          (index + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
        items[next].focus();
      }}>
      {choices.map(choice => (
        <button key={choice} type="button" aria-pressed={preference === choice}
          lang={choice === "auto" ? locale : choice} onClick={() => choose(choice)}>
          {choice === "auto" ? <Monitor size={17} aria-hidden="true"/> : <small>{choice.toUpperCase()}</small>}
          <span>{choice === "auto" ? system : languages[choice]}</span>
          {choice === preference && <Check size={17} strokeWidth={2.5} aria-hidden="true"/>}
        </button>
      ))}
    </div>
  </div>;
}
