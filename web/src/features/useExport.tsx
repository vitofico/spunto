import { useEffect, useRef, useState } from "react";
import { t } from "../lib/i18n";
import { api } from "../lib/api";
import { useToast } from "../components/core/Toast";
import { formatBytes } from "./format";
import { assertCurrentRequest, requestGeneration } from "../lib/identity";

const filename = "spunto-export.zip";
type Picker = (options: {
  suggestedName: string;
}) => Promise<FileSystemFileHandle>;
const picker = (window as Window & { showSaveFilePicker?: Picker })
  .showSaveFilePicker;

export async function saveExport(
  response: Response,
  generation: number,
  signal: AbortSignal,
  progress: (bytes: number) => void,
  handle?: FileSystemFileHandle,
) {
  const assertActive = () => {
    signal.throwIfAborted();
    assertCurrentRequest(generation);
  };
  assertActive();
  let bytes = 0;
  const body = response.body?.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        assertActive();
        bytes += chunk.byteLength;
        progress(bytes);
        controller.enqueue(chunk);
      },
    }),
  );
  if (handle && body) {
    const file = await handle.createWritable();
    try {
      await body.pipeTo(file, {
        preventClose: true,
        preventAbort: true,
        signal,
      });
      assertActive();
      await file.close();
    } catch (error) {
      await file.abort().catch(() => {});
      throw error;
    }
  } else {
    const blob = await (
      body ? new Response(body, { headers: response.headers }) : response
    ).blob();
    assertActive();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    // Keep the link alive while the browser starts its download.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
  return response.headers.get("X-Spunto-Export-Partial") === "true";
}

export function useExport(
  onSuccess?: () => void,
  exclude = false,
  report?: (summary?: string) => void,
) {
  const toast = useToast();
  const active = useRef<AbortController | null>(null);
  const [downloaded, setDownloaded] = useState<number | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  useEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    [],
  );
  async function start(direct = false) {
    if (active.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    const generation = requestGeneration();
    setDownloaded(0);
    setWarning(null);
    report?.();
    let shownAt = 0;
    const showProgress = (bytes: number) => {
      if (Date.now() - shownAt < 500) return;
      shownAt = Date.now();
      setDownloaded(bytes);
    };
    try {
      const handle =
        direct && picker
          ? await picker.call(window, { suggestedName: filename })
          : undefined;
      signal.throwIfAborted();
      assertCurrentRequest(generation);
      const response = await api.exportNotes(signal, exclude);
      const partial = await saveExport(
        response,
        generation,
        signal,
        showProgress,
        handle,
      );
      const missing = Number(
        response.headers.get("X-Spunto-Missing-Attachments"),
      );
      const excluded = Number(
        response.headers.get("X-Spunto-Excluded-Private"),
      );
      if (missing || exclude)
        report?.(t("transfer.summary", { missing, excluded }));
      if (partial) setWarning(t("transfer.partial"));
      else {
        toast.show({ message: t("transfer.done") });
        onSuccess?.();
      }
    } catch (error) {
      if (
        !signal.aborted &&
        !(error instanceof DOMException && error.name === "AbortError")
      )
        setWarning(
          error instanceof Error
            ? error.message
            : t("settingsdata.export_failed"),
        );
    } finally {
      if (active.current === controller) {
        active.current = null;
        setDownloaded(null);
      }
    }
  }
  const progress = (
    <>
      {downloaded !== null && (
        <div>
          {/* The changing size stays outside the live region, or it is read out over and over. */}
          <span role="status" className={downloaded ? "sr-only" : undefined}>
            {t("settingsdata.preparing_export")}
          </span>
          {downloaded > 0 && (
            <span>
              {t("transfer.bytes", { size: formatBytes(downloaded) })}
            </span>
          )}
          <button type="button" onClick={() => active.current?.abort()}>
            {t("transfer.cancel")}
          </button>
        </div>
      )}
      {warning && (
        <p role="alert" className="error">
          {warning}
        </p>
      )}
    </>
  );
  return { start, progress, busy: downloaded !== null, canStream: !!picker };
}
