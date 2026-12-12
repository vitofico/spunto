import { Link } from "wouter";
import { t } from "../lib/i18n";
export function RecoveryChecklist() {
  return (
    <section className="notice" aria-label={t("access.recovery_title")}>
      <h2>{t("access.recovery_title")}</h2>
      <p>{t("access.recovery_help")}</p>
      <ol>
        <li>
          <Link href="/drafts">{t("drafts.title")}</Link> —{" "}
          {t("access.recover_drafts")}
        </li>
        <li>
          <Link href="/settings/devices">{t("settings.devices")}</Link> —{" "}
          {t("access.review_devices")}
        </li>
        <li>
          <Link href="/settings/tokens">{t("settings.access_tokens")}</Link> —{" "}
          {t("access.review_tokens")}
        </li>
      </ol>
    </section>
  );
}
