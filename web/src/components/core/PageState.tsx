import type { ReactNode } from "react";
import type { FetchStatus } from "@tanstack/react-query";
import { t } from "../../lib/i18n";

/** A first load: offline, a query waits for the connection instead of running. */
export function Loading({
  query,
  children,
}: {
  query: { fetchStatus: FetchStatus };
  children: ReactNode;
}) {
  return (
    <p className="page-status" role="status">
      {query.fetchStatus === "paused" ? t("ask.offline") : children}
    </p>
  );
}

/** Why something did not load, with the way to load it again. */
export function LoadError({
  error,
  retry,
  busy,
  children,
}: {
  error: Error;
  retry: () => unknown;
  busy?: boolean;
  children?: ReactNode;
}) {
  return (
    <p className="error" role="alert">
      {error.message}{" "}
      <button className="button" disabled={busy} onClick={() => void retry()}>
        {t("app.try_again")}
      </button>
      {children}
    </p>
  );
}
