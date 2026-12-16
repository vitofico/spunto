import { t, useLanguage } from "../../lib/i18n";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { formatShortcut } from "../../lib/platform";
import styles from "./FirstRunGuide.module.css";

export {
  GUIDE_COMPLETED_KEY,
  hasCompletedGuide,
  markGuideCompleted,
} from "../../lib/guide";

function SearchExample() {
  const query = t("firstrunguide.search_bookshop");
  const result = t("firstrunguide.remember_the_tiny_bookshop_by_the_station");
  const term = query.slice(query.lastIndexOf(":") + 1).trim();
  const index = result.indexOf(term);
  return (
    <>
      <p className={styles.query}>{query}</p>
      <p>
        {index < 0 ? (
          result
        ) : (
          <>
            {result.slice(0, index)}
            <span>{term}</span>
            {result.slice(index + term.length)}
          </>
        )}
      </p>
    </>
  );
}

const steps = () => [
  {
    name: t("firstrunguide.capture"),
    title: t("firstrunguide.catch"),
    body: t("firstrunguide.write_a_thought_a_link_or_a_checklist"),
    example: (
      <p>{t("firstrunguide.remember_the_tiny_bookshop_by_the_station")}</p>
    ),
    hint: () =>
      t("firstrunguide.use_save_or_press_value1_to_add_your", {
        value1: formatShortcut("mod+enter"),
      }),
  },
  {
    name: t("app.labels"),
    title: t("firstrunguide.labels_live_in_your_words"),
    body: t("firstrunguide.add_reading_anywhere_in_a_note_use_a"),
    example: (
      <p>
        {t("firstrunguide.a_book_to_come_back_to")}
        <span>#reading/books</span>
      </p>
    ),
    hint: t("firstrunguide.open_a_label_to_see_its_notes_and"),
  },
  {
    name: t("app.search"),
    title: t("firstrunguide.find_the_thought_again"),
    body: t("firstrunguide.search_words_or_labels_from_search_if_ai"),
    example: <SearchExample />,
    hint: t("firstrunguide.ai_is_optional_manage_its_features_and_where"),
  },
  {
    name: t("firstrunguide.your_devices"),
    title: t("firstrunguide.your_notes_across_your_devices"),
    body: t("firstrunguide.saved_notes_live_on_your_spunto_server_pair"),
    example: (
      <p className={styles.query}>
        {t("firstrunguide.settings_devices_pair_an_android_device")}
      </p>
    ),
    hint: t("firstrunguide.android_keeps_a_local_copy_and_syncs_when"),
  },
];

export function FirstRunGuide({
  onSkip,
  onFinish,
  viewer = false,
  onDevices,
}: {
  viewer?: boolean;
  onDevices?: () => void;
  onSkip: () => void;
  onFinish: () => void;
}) {
  useLanguage();
  const [step, setStep] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const topics = steps();
  const current = topics[step];
  useLayoutEffect(() => {
    setExpanded(false);
    heading.current?.focus();
  }, [step]);
  // Escape skips, like Skip, unless something on top (a dialog) handles it.
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector("dialog[open]")) return;
      event.preventDefault();
      if (expanded) {
        setExpanded(false);
        trigger.current?.focus();
        return;
      }
      onSkip();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [onSkip, expanded]);
  return (
    <main
      className={styles.guide}
      aria-label={t("firstrunguide.getting_started_with_spunto")}
    >
      <header className={styles.header}>
        <span className="wordmark">
          spunto<span>.</span>
        </span>
        <button className="button" onClick={onSkip}>
          {t("review.skip")}
        </button>
      </header>
      <section className={styles.content} aria-labelledby="guide-title">
        <div className={styles.topics}>
          <p id="guide-progress" className={styles.progress}>
            {t("firstrunguide.progress", {
              step: step + 1,
              total: topics.length,
              name: current.name,
            })}
          </p>
          <button
            type="button"
            className="button"
            aria-expanded={expanded}
            ref={trigger}
            onClick={() => setExpanded(!expanded)}
          >
            {t("journey.topics")}
          </button>
        </div>
        {expanded && (
          <div className={styles.jump}>
            {topics.map(({ name }, index) => (
              <button
                type="button"
                className="button"
                key={index}
                aria-current={index === step ? "step" : undefined}
                onClick={() => {
                  setExpanded(false);
                  setStep(index);
                  heading.current?.focus();
                }}
              >
                {index + 1} · {name}
              </button>
            ))}
          </div>
        )}
        <div className={styles.track} aria-hidden="true">
          <div style={{ width: ((step + 1) / topics.length) * 100 + "%" }} />
        </div>
        <h1
          id="guide-title"
          aria-describedby="guide-progress"
          ref={heading}
          tabIndex={-1}
        >
          {current.title}
        </h1>
        <p className={styles.body}>
          {viewer && step === 0 ? t("firstrunguide.viewer") : current.body}
        </p>
        <figure className={styles.example}>
          <figcaption>{t("firstrunguide.example")}</figcaption>
          <div>{current.example}</div>
        </figure>
        {typeof current.hint === "function" ? (
          !viewer && <p className={styles.shortcut}>{current.hint()}</p>
        ) : (
          <p className={styles.hint}>{current.hint}</p>
        )}
        {viewer && step === topics.length - 1 && (
          <p className={styles.hint}>{t("firstrunguide.viewer")}</p>
        )}
        <nav
          className={styles.actions}
          aria-label={t("firstrunguide.guide_steps")}
        >
          <button
            className="button"
            disabled={step === 0}
            onClick={() => setStep(step - 1)}
          >
            {t("slots.back")}
          </button>
          {step === topics.length - 1 && onDevices && (
            <button className="button" onClick={onDevices}>
              {t("firstrunguide.open_devices")}
            </button>
          )}
          {step === topics.length - 1 ? (
            <button className="button primary" onClick={onFinish}>
              {viewer
                ? t("firstrunguide.browse")
                : t("firstrunguide.start_writing")}
            </button>
          ) : (
            <button
              className="button primary"
              title={topics[step + 1].title}
              aria-description={topics[step + 1].title}
              onClick={() => setStep(step + 1)}
            >
              {t("firstrunguide.next")}
            </button>
          )}
        </nav>
      </section>
    </main>
  );
}
