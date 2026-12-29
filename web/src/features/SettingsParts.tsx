import { t, useLanguage } from "../lib/i18n";
import { useDocumentTitle } from "../lib/useDocumentTitle";
/** A failed load passes [onRetry] and can be asked for again in place; a failed action has its own button. */
export function ErrorLine({
  error,
  onRetry,
}: {
  error: Error | null;
  onRetry?: () => unknown;
}) {
  useLanguage();
  return error ? (
    <>
      <p className="error" role="alert">
        {error.message}
      </p>
      {onRetry && (
        <button type="button" className="button" onClick={() => void onRetry()}>
          {t("app.try_again")}
        </button>
      )}
    </>
  ) : null;
}
/** The error of the action tried last: an older failure never covers it or outlives it. */
export function lastError(
  ...actions: { submittedAt: number; error: Error | null }[]
) {
  return actions.reduce((last, action) =>
    action.submittedAt > last.submittedAt ? action : last,
  ).error;
}
export function PageTitle({ page }: { page: string }) {
  useLanguage();
  useDocumentTitle(page);
  return null;
}
