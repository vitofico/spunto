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

export default function About() {
  const { data } = useQuery({ queryKey: ["meta"], queryFn: api.meta });
  const revision = import.meta.env.VITE_SOURCE_REVISION ?? "dev";
  const url = sourceLocation(revision, import.meta.env.VITE_SOURCE_URL);
  return (
    <>
      <h1>{t("about.title")}</h1>
      <p>
        {data?.version && data.version !== "dev"
          ? data.version
          : t("about.development")}
      </p>
      {url && (
        <p>
          <a href={url}>{t("about.source")}</a>
        </p>
      )}
      <details>
        <summary>AGPL-3.0-only</summary>
        <pre className="legal-text" lang="en">
          {license}
        </pre>
      </details>
      <details>
        <summary>{t("about.privacy")}</summary>
        <pre className="legal-text" lang="en">
          {privacy}
        </pre>
      </details>
      <h2>{t("about.notices")}</h2>
      <ul>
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
