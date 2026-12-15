import { useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "wouter";
import { getLanguage, t, useLanguage } from "../../lib/i18n";
import type { Note } from "../../lib";
import { duration, wordCount, taskSummary } from "./reading";
import styles from "./Reading.module.css";

export const defaults = {
  mode: false,
  large: false,
  space: false,
  sans: false,
};
type Preferences = typeof defaults;

export function Reader({
  note,
  body,
  options,
  setOptions,
  openHistory,
  children,
}: {
  note: Note;
  body: string;
  options: Preferences;
  setOptions: (options: Preferences) => void;
  openHistory?: () => void;
  children: ReactNode;
}) {
  const locale = useLanguage();
  const header = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  const progress = useMemo(
    () => taskSummary(note.html, body),
    [note.html, body, locale],
  );
  const words = useMemo(() => wordCount(body), [body]);
  const characters = useMemo(
    () => (open ? Array.from(body).length : 0),
    [body, open],
  );
  return (
    <>
      <details
        ref={header}
        className={styles.options}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary>
          {options.mode ? t("reading.mode") : t("reading.tools")}
          {progress && (
            <span className={styles.meta} aria-live="polite">
              {progress}
            </span>
          )}
        </summary>
        {open && (
          <>
            {openHistory && (
              <>
                <label>
                  <input
                    type="checkbox"
                    checked={options.mode}
                    onChange={() =>
                      setOptions({ ...options, mode: !options.mode })
                    }
                  />
                  {t("reading.mode")}
                </label>
                <p className="muted">{t("reading.hint")}</p>
              </>
            )}
            <div>
              {(["large", "space", "sans"] as const)
                .filter((key) => key !== "sans" || !note.machine)
                .map((key) => (
                  <label key={key}>
                    <input
                      type="checkbox"
                      checked={options[key]}
                      onChange={() =>
                        setOptions({ ...options, [key]: !options[key] })
                      }
                    />
                    {t(`reading.${key}`)}
                  </label>
                ))}
              <button
                className="button"
                disabled={!Object.values(options).some(Boolean)}
                onClick={() => setOptions(defaults)}
              >
                {t("reading.reset")}
              </button>
            </div>
            <p className="overline">{t("reading.details")}</p>
            <p className={styles.meta}>
              {t("reading.words")} {words.toLocaleString(getLanguage())} ·{" "}
              {t("reading.chars")} {characters.toLocaleString(getLanguage())}
              {words > 0 && " · " + duration(words)}
              {note.version > 0 &&
                " · " + t("note.version_value1", { value1: note.version })}
            </p>
            <div>
              {note.labels?.map((label) => (
                <Link
                  className="label-pill"
                  key={label}
                  href={"/l/" + encodeURIComponent(label)}
                >
                  {label}
                </Link>
              ))}
              {openHistory && (
                <button className="button" onClick={openHistory}>
                  {t("reading.history")}
                </button>
              )}
            </div>
          </>
        )}
      </details>
      <div
        className={styles.reader}
        data-protected={options.mode || undefined}
        data-large={options.large || undefined}
        data-space={options.space || undefined}
        data-sans={options.sans || undefined}
      >
        {children}
      </div>
      {(words > 200 || body.length > 1200) && (
        <button
          className="button"
          onClick={() => {
            header.current
              ?.querySelector("summary")
              ?.focus({ preventScroll: true });
            header.current?.scrollIntoView?.({ block: "start" });
          }}
        >
          {t("reading.top")}
        </button>
      )}
    </>
  );
}
