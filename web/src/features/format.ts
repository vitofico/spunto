import { willSentence as englishWillSentence } from "./willSentence";
import { getLanguage, hasTranslation, t } from "../lib/i18n";
/** A localized count; the catalog supplies every grammatical form. */
export function plural(count: number, key: string) {
  return t(`count.${key}`, { count });
}

/** A full answer may leave more on the server, so its count is a minimum: "500+". */
export function countOf(count: number, full: boolean) {
  return full ? count.toLocaleString(getLanguage()) + "+" : count;
}

/** Sizes in the unit people read: "24 bytes", "3.4 KB", "12 MB". */
export function formatBytes(bytes: number) {
  if (bytes < 1000) return plural(bytes, "byte");
  const [value, unit] =
    bytes < 1_000_000
      ? [bytes / 1000, "KB"]
      : bytes < 1_000_000_000
        ? [bytes / 1_000_000, "MB"]
        : [bytes / 1_000_000_000, "GB"];
  return `${value.toLocaleString(getLanguage(), { maximumFractionDigits: value < 10 ? 1 : 0 })} ${unit}`;
}

/** A date and time in words: "21 Oct 2026, 14:32". */
export function formatWhen(value: string | number) {
  return new Date(value).toLocaleString(getLanguage(), {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

const words: Record<string, string> = {
  min: "minimum",
  max: "maximum",
  url: "URL",
  urls: "URLs",
  id: "ID",
  ai: "AI",
};

/** A setting key as a label when the schema gives no title: "min_notes" → "Minimum notes". */
export function humanize(key: string) {
  if (hasTranslation(`choice.${key}`)) return t(`choice.${key}`);
  const text = key
    .split(/[_\-\s]+/)
    .filter(Boolean)
    .map((word) =>
      word === "min"
        ? t("format.minimum")
        : word === "max"
          ? t("format.maximum")
          : (words[word.toLowerCase()] ?? word.toLowerCase()),
    )
    .join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * An enum value as a choice: "sunday" → "Sunday"; language codes by name ("it" → "Italian").
 * Only identifier-like values are reworded; others, such as note titles, stay as written.
 */
export function choiceLabel(choice: unknown) {
  if (typeof choice !== "string") return String(choice);
  if (/^[a-z]{2}$/.test(choice)) {
    try {
      return (
        new Intl.DisplayNames(getLanguage(), { type: "language" }).of(choice) ??
        choice.toUpperCase()
      );
    } catch {
      return choice.toUpperCase();
    }
  }
  return /^[a-z0-9]+([_-][a-z0-9]+)*$/.test(choice) ? humanize(choice) : choice;
}

/** A permission sentence read after "It will", as on the phone: "Reads attachments" → "Read attachments", "Never reads" → "Never read". */
export function willSentence(sentence: string): string {
  return getLanguage() === "en" ? englishWillSentence(sentence) : sentence;
}

/** "Chrome on macOS" from a browser's user agent; anything unrecognised stays as it is. */
export function browserName(agent: string) {
  const browser = /Edg(e|A|iOS)?\//.test(agent)
    ? "Edge"
    : /OPR\//.test(agent)
      ? "Opera"
      : /Firefox\/|FxiOS\//.test(agent)
        ? "Firefox"
        : /Chrome\/|CriOS\//.test(agent)
          ? "Chrome"
          : /Safari\//.test(agent)
            ? "Safari"
            : null;
  const system = /Android/.test(agent)
    ? "Android"
    : /iPhone|iPad|iPod/.test(agent)
      ? "iOS"
      : /Macintosh|Mac OS X/.test(agent)
        ? "macOS"
        : /Windows/.test(agent)
          ? "Windows"
          : /CrOS/.test(agent)
            ? "ChromeOS"
            : /Linux/.test(agent)
              ? "Linux"
              : null;
  if (browser && system)
    return t("format.browser_on_system", { browser, system });
  return browser ?? system ?? agent;
}

/** The current minute as a `datetime-local` value, which has no time zone. */
export function localMinute() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
}
