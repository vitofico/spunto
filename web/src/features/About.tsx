import { useState } from "react";
import styles from "./Feature.module.css";
import { copyText } from "./copy";
import { useQuery } from "@tanstack/react-query";
import { t } from "../lib/i18n";
import { api } from "../lib/api";
import { license, privacy } from "virtual:spunto-legal";

export function sourceLocation(revision: string, custom?: string) {
  const sha = /^[a-f0-9]{40}$/i.test(revision) ? revision : "";
  const upstream = "https://github.com/vitofico/spunto";
  if (custom) {
    try {
      const url = new URL(custom.replace("{revision}", sha));
      if (url.protocol === "https:" || url.protocol === "http:")
        return url.href;
    } catch {
      /* An incomplete build override is not a project URL. */
    }
    return undefined;
  }
  return sha ? upstream + "/tree/" + sha : upstream;
}

export function LegalDocument({
  title,
  text,
}: {
  title: string;
  text: string;
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const term = query.trim().toLowerCase();
  const matches = term
    ? text.split(/\n\s*\n/).filter((p) => p.toLowerCase().includes(term))
    : [];
  const count = matches.length;
  return (
    <details className={styles.formDetails}>
      <summary>{title}</summary>
      <label className={styles.formField}>
        {t("uxsettings.find_document")} · {title}
        <input
          type="search"
          className="field"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setIndex(0);
          }}
        />
      </label>
      {term && (
        <div className={styles.formActions}>
          <span role="status">
            {count ? index + 1 + " / " + count : t("uxsettings.no_match")}
          </span>
          {count > 1 && (
            <>
              <button
                type="button"
                onClick={() => setIndex((index + count - 1) % count)}
              >
                {t("uxsettings.previous")}
              </button>
              <button
                type="button"
                onClick={() => setIndex((index + 1) % count)}
              >
                {t("uxsettings.next")}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setIndex(0);
            }}
          >
            {t("uxsettings.clear")}
          </button>
        </div>
      )}
      <pre className="legal-text" lang="en">
        {term ? matches[index] : text}
      </pre>
    </details>
  );
}

export default function About() {
  const { data } = useQuery({ queryKey: ["meta"], queryFn: api.meta });
  const revision = import.meta.env.VITE_SOURCE_REVISION ?? "dev";
  const url = sourceLocation(revision, import.meta.env.VITE_SOURCE_URL);
  const version =
    data?.version && data.version !== "dev" ? data.version : undefined;
  const [message, setMessage] = useState("");
  const copy = async (value: string) => {
    setMessage("");
    setMessage(
      (await copyText(value)) ? "uxsettings.copied" : "uxsettings.copy_error",
    );
  };
  return (
    <>
      <h1>{t("about.title")}</h1>
      <p className={styles.formActions}>
        {version ?? t("about.development")}
        {version && (
          <button type="button" onClick={() => void copy(version)}>
            {t("uxsettings.copy_version")}
          </button>
        )}
      </p>
      {url && (
        <p className={styles.formActions}>
          <a href={url}>{t("about.source")}</a>
          <button type="button" onClick={() => void copy(url)}>
            {t("uxsettings.copy_url")}
          </button>
        </p>
      )}
      <span role="status">{message && t(message)}</span>
      <LegalDocument title="AGPL-3.0-only" text={license} />
      <LegalDocument title={t("about.privacy")} text={privacy} />
      <h2>{t("about.notices")}</h2>
      <ul className={styles.notices}>
        {import.meta.env.PROD && (
          <li>
            <a href="/third-party-notices.txt">{t("about.notices")}</a>
          </li>
        )}
        {["Inter", "Literata", "JetBrains Mono"].map((name) => (
          <li key={name}>
            <a
              href={
                "/fonts/" + name.replace(" ", "").toLowerCase() + "-OFL.txt"
              }
            >
              {name} · OFL
            </a>
          </li>
        ))}
      </ul>
    </>
  );
}
