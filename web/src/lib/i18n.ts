import { useSyncExternalStore } from "react";
import englishJson from "../locales/en.json";

export type PluralMessage = Partial<Record<Intl.LDMLPluralRule, string>> & {
  other: string;
};
export interface Catalog {
  nativeName: string;
  direction?: "ltr" | "rtl";
  messages: Record<string, string | PluralMessage>;
}
const english = englishJson as Catalog;
export const languageStorageKey = "spunto:language";
// Production catalogs are hashed JSON assets. A failed module import can
// stay cached for the page lifetime, so retries use fetch even in dev.
const urls = import.meta.glob<string>(
  ["../locales/*.json", "!../locales/en.json"],
  { eager: true, import: "default", query: "?url&no-inline" },
);
const loaders =
  import.meta.env.DEV &&
  import.meta.glob<Catalog>(["../locales/*.json", "!../locales/en.json"], {
    import: "default",
  });
const names = import.meta.glob<{
  nativeName: string;
  unavailable: string;
  retry: string;
}>("../locales/*.json", {
  import: "default",
  query: "?locale-metadata",
  eager: true,
});
const codeOf = (file: string) =>
  file
    .split("/")
    .at(-1)!
    .replace(/\.json$/, "");
export const catalogs: Record<string, Catalog> = { en: english };
export const languages = Object.entries(names).map(([file, metadata]) => ({
  code: codeOf(file),
  ...metadata,
}));
export function resolveLanguage(
  preferred: readonly string[],
  available = languages.map((language) => language.code),
): string {
  for (const requested of preferred) {
    const canonical = requested.toLowerCase().replaceAll("_", "-");
    const exact = available.find((code) => code.toLowerCase() === canonical);
    if (exact) return exact;
    const base = canonical.split("-")[0];
    const language = available.find((code) => code.toLowerCase() === base);
    if (language) return language;
  }
  return "en";
}
export function readLanguage(): string {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(languageStorageKey);
  } catch {
    /* Storage can be disabled. */
  }
  return resolveLanguage([
    ...(saved ? [saved] : []),
    ...(typeof navigator === "undefined" ? [] : navigator.languages),
  ]);
}
let locale = "en";
let requested = 0;
let failed = "";
let failedChoice = false;
const unavailable = new Set<string>();
export function useLanguageFailure() {
  const language = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => failed,
    () => "",
  );
  return languages.find((entry) => entry.code === language);
}
const listeners = new Set<() => void>();
function applyDocumentLanguage() {
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale;
    document.documentElement.dir = catalogs[locale]?.direction ?? "ltr";
  }
}
applyDocumentLanguage();
export function getLanguage() {
  return locale;
}
/** `chosen` keeps the language in this browser; without it the app follows the browser. */
export async function setLanguage(value: string, chosen = false) {
  const request = ++requested;
  const next = resolveLanguage([value]);
  if (!catalogs[next]) {
    const file = "../locales/" + next + ".json";
    try {
      if (loaders && !unavailable.has(next))
        catalogs[next] = await loaders[file]();
      else {
        const response = await fetch(urls[file]);
        if (!response.ok) throw new Error("Missing catalog");
        const catalog: Catalog = await response.json();
        if (!catalog.messages) throw new Error("Invalid catalog");
        catalogs[next] = catalog;
      }
    } catch {
      unavailable.add(next);
      if (request === requested) {
        failed = next;
        failedChoice = chosen;
        listeners.forEach((listener) => listener());
      }
      return false;
    }
  }
  if (request !== requested) return;
  failed = "";
  locale = next;
  if (chosen)
    try {
      localStorage.setItem(languageStorageKey, locale);
    } catch {
      /* Switching still works without persistence. */
    }
  applyDocumentLanguage();
  listeners.forEach((listener) => listener());
}
export function retryLanguage() {
  return setLanguage(failed, failedChoice);
}
/** Settles once the language of this visit is loaded, or could not be. */
export let languageReady: Promise<unknown> | undefined;
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === languageStorageKey) void setLanguage(readLanguage());
  });
  const initial = readLanguage();
  if (initial !== "en") languageReady = setLanguage(initial);
}
export function useLanguage() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getLanguage,
    () => "en",
  );
}
export function translate(
  catalog: Catalog,
  language: string,
  key: string,
  values: Record<string, string | number> = {},
): string {
  const message =
    catalog.messages[key] ?? (english.messages as Catalog["messages"])[key];
  if (message === undefined) throw new Error(`Unknown translation key: ${key}`);
  const template =
    typeof message === "string"
      ? message
      : (message[new Intl.PluralRules(language).select(Number(values.count))] ??
        message.other);
  return template.replace(
    /\{([A-Za-z_][A-Za-z0-9_]*)\}/g,
    (_, name: string) => {
      const value = values[name];
      if (value === undefined)
        throw new Error(`Missing translation argument: ${key}.${name}`);
      return typeof value === "number" ? value.toLocaleString(language) : value;
    },
  );
}
export function t(key: string, values?: Record<string, string | number>) {
  return translate(catalogs[locale] ?? english, locale, key, values);
}

export function hasTranslation(key: string) {
  return Object.hasOwn(english.messages, key);
}
