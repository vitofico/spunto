import { useEffect, useState } from "react";
import { t, useLanguage } from "../lib/i18n";
import { copyText } from "./copy";

/** Says whether the text reached the clipboard: briefly when it did, until the next try when it did not. */
export function CopyButton({
  text,
  label,
  className,
}: {
  text: string;
  label: string;
  className?: string;
}) {
  useLanguage();
  const [result, setResult] = useState<{ copied: boolean }>();
  useEffect(() => {
    if (!result?.copied) return;
    const timer = setTimeout(() => setResult(undefined), 2000);
    return () => clearTimeout(timer);
  }, [result]);
  return (
    <>
      <button
        type="button"
        className={className}
        onClick={() =>
          void copyText(text).then((copied) => setResult({ copied }))
        }
      >
        {result?.copied ? t("settingsaccess.copied") : label}
      </button>
      <span
        aria-live="polite"
        className={result && (result.copied ? "sr-only" : "error")}
      >
        {result && t(result.copied ? "settingsaccess.copied" : "copy.failed")}
      </span>
    </>
  );
}
