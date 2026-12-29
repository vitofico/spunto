import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "./lib";
import App, { LoadBoundary } from "./App";
import {
  languageReady,
  retryLanguage,
  t,
  useLanguage,
  useLanguageFailure,
} from "./lib/i18n";

import { ToastProvider } from "./components/core/Toast";
import { followBackgroundStyle } from "./lib/background-style";
import { followNotesLayout } from "./lib/notes-layout";
import { followThemeColor } from "./lib/theme-color";
import "./styles/global.css";

function LanguageNotice() {
  useLanguage();
  const choice = useLanguageFailure();
  if (!choice) return null;
  return (
    <aside className="notice" role="status">
      {t("language.unavailable", { name: choice.nativeName })}{" "}
      <span lang={choice.code}>
        {choice.unavailable.replace("{name}", choice.nativeName)}
      </span>{" "}
      <button className="button" onClick={() => void retryLanguage()}>
        {t("language.retry")} · <span lang={choice.code}>{choice.retry}</span>
      </button>
    </aside>
  );
}

followBackgroundStyle();
followNotesLayout();
followThemeColor();
// Open in the reader's language, but never wait long for a slow catalog.
if (languageReady)
  await Promise.race([
    languageReady,
    new Promise((resolve) => setTimeout(resolve, 1000)),
  ]);
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <LanguageNotice />
        {/* The last resort: any failure above the page's own boundaries. */}
        <LoadBoundary location="" onRetry={() => location.reload()}>
          <App />
        </LoadBoundary>
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
