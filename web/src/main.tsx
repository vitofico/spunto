import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "./lib";
import App from "./App";
import { t, useLanguage, useLanguageFailure, setLanguage } from "./lib/i18n";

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
      <button className="button" onClick={() => void setLanguage(choice.code)}>
        {t("language.retry")} · <span lang={choice.code}>{choice.retry}</span>
      </button>
    </aside>
  );
}

followBackgroundStyle();
followNotesLayout();
followThemeColor();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <LanguageNotice />
        <App />
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
