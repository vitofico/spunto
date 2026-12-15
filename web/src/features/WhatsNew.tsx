import { useEffect, useState } from "react";
import { useWorkspaceRole } from "../lib/query";
import { Link } from "wouter";
import { t } from "../lib/i18n";
import styles from "./Feature.module.css";

const seenKey = "spunto:whats-new-seen";
// Advance this ID when adding the next group of updates.
const latestUpdate = "2026-12-15-unified";

export function useUnreadWhatsNew(isOpen: boolean) {
  const [seen, setSeen] = useState(() => {
    try {
      return localStorage.getItem(seenKey);
    } catch {
      return null;
    }
  });

  useEffect(() => {
    if (!isOpen) return;
    setSeen(latestUpdate);
    try {
      localStorage.setItem(seenKey, latestUpdate);
    } catch {
      // The page still works when storage is unavailable.
    }
  }, [isOpen]);

  useEffect(() => {
    const update = (event: StorageEvent) => {
      if (event.key === seenKey || event.key === null) setSeen(event.newValue);
    };
    window.addEventListener("storage", update);
    return () => window.removeEventListener("storage", update);
  }, []);

  return !isOpen && seen !== latestUpdate;
}

export function WhatsNew() {
  const role = useWorkspaceRole();
  const [preview, setPreview] = useState(false);
  return (
    <div className={styles.updates}>
      <h1>{t("whatsnew.title")}</h1>
      <article>
        <h2 className="overline">{t("whatsnew.latest")}</h2>
        <h3>{t("navigation.title")}</h3>
        <p>{t("navigation.body")}</p>
      </article>
      <article>
        <h3>{t("navigation.fontTitle")}</h3>
        <p>{t("navigation.fontBody")}</p>
        <Link href="/settings/appearance">{t("whatsnew.open_appearance")}</Link>
      </article>
      <article>
        <h2 className="overline">{t("whatsnew.earlier")}</h2>
        <h3>{t("images.what_new_title")}</h3>
        <p>{t("images.what_new_body")}</p>
      </article>
      <article>
        <h3>{t("whatsnew.search_title")}</h3>
        <p>{t("whatsnew.search_body")}</p>
        <Link href="/search">{t("whatsnew.open_search")}</Link>
      </article>
      <article>
        <h3>{t("whatsnew.recovery_title")}</h3>
        <p>{t("whatsnew.recovery_body")}</p>
      </article>
      <article>
        <h3>{t("whatsnew.pigment_title")}</h3>
        <p>{t("whatsnew.pigment_body")}</p>
      </article>
      <article>
        <h3>{t("whatsnew.note_tools_title")}</h3>
        <p>{t("whatsnew.note_tools_body")}</p>
        <button
          className="button"
          aria-expanded={preview}
          onClick={() => setPreview(!preview)}
        >
          {t("whatsnew.preview")}
        </button>
        {preview && (
          <div className="card">
            <p>
              {t(
                role === "owner"
                  ? "whatsnew.owner_tools"
                  : "whatsnew.read_only",
              )}
            </p>
            <p>
              <del>{t("whatsnew.before")}</del>
            </p>
            <p>
              <ins>{t("whatsnew.after")}</ins>
            </p>
          </div>
        )}
      </article>
      <article>
        <h3>{t("whatsnew.prugna_title")}</h3>
        <p>{t("whatsnew.prugna_body")}</p>
        <Link href="/settings/appearance">
          {t("appearancepanel.appearance")}
        </Link>
      </article>
      <article>
        <h3>{t("whatsnew.plain_title")}</h3>
        <p>{t("whatsnew.plain_body")}</p>
        <Link href="/settings/appearance">
          {t("appearancepanel.appearance")}
        </Link>
      </article>
    </div>
  );
}
