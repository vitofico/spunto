import { t, useLanguage } from "../lib/i18n";
import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "../lib/api-types";
import { api, request } from "../lib/api";
import { VocabularyOutput } from "./Vocabulary";
import { formatBytes, plural } from "./format";
import { ErrorLine, lastError } from "./SettingsParts";
import styles from "./Feature.module.css";

const namedSources = {
  obsidian: "Obsidian",
  notion: "Notion",
  evernote: "Evernote",
} as const;
type ImportState = components["schemas"]["ImportState"];
type SourceFormat = "markdown" | keyof typeof namedSources;

type Preview = {
  archive_id: string;
  report_url?: string;
  report: {
    files?: {
      file: string;
      note_id: string;
      outcome: string;
      problems: { reason: string; target?: string }[];
    }[];
    files_truncated?: boolean;
    notes: number;
    attachments: number;
    attachment_bytes: number;
    missing_links: number;
    unsupported_items?: number;
    planned?: {
      created: number;
      updated: number;
      unchanged: number;
      skipped_owner_edits: number;
    };
  };
};

const jobKey = ["markdown-import", "job"];
const underway = (job?: ImportState) =>
  job?.state === "queued" || job?.state === "running";

export function MarkdownImport() {
  useLanguage();
  const client = useQueryClient();
  const formatId = useId();
  const [format, setFormat] = useState<SourceFormat>("markdown");
  const [preview, setPreview] = useState<Preview>();
  const [queued, setQueued] = useState(false);
  const upload = useMutation({
    mutationFn: async ({
      file,
      source,
    }: {
      file: File;
      source: SourceFormat;
    }) => {
      if (!file.size || file.size > 20_000_000)
        throw new Error(t("markdownimport.file_size_limit"));
      const form = new FormData();
      form.append("file", file);
      const query = source === "markdown" ? "" : `?source_format=${source}`;
      return request<Preview>(
        `/api/v1/plugins/markdown-import/upload${query}`,
        {
          method: "POST",
          body: form,
        },
      );
    },
    onMutate: () => {
      setPreview(undefined);
      setQueued(false);
    },
    onSuccess: setPreview,
  });
  const job = useQuery({
    queryKey: jobKey,
    queryFn: async () => {
      const job = await request<ImportState>(
        "/api/v1/plugins/markdown-import/job",
      );
      return {
        ...job,
        report:
          job.state === "done"
            ? await api.pluginRoute("markdown-import", "report")
            : undefined,
      };
    },
    retry: false,
    refetchInterval: (query) => (underway(query.state.data) ? 3000 : false),
  });
  const running = underway(job.data);
  const ran = useRef(running);
  useEffect(() => {
    // A failed import keeps the notes it had already created.
    if (ran.current && !running) {
      void client.invalidateQueries({ queryKey: ["notes"] });
      void client.invalidateQueries({ queryKey: ["labels"] });
    }
    ran.current = running;
  }, [client, running]);
  const importing = useMutation({
    mutationFn: () =>
      api.pluginRoute("markdown-import", "import", "POST", {
        archive_id: preview!.archive_id,
      }),
    onSuccess: () => {
      setQueued(true);
      client.setQueryData(jobKey, { state: "queued" });
      return client.invalidateQueries({ queryKey: jobKey });
    },
  });
  const busy = upload.isPending || importing.isPending;
  const error = lastError(upload, importing);
  // A new preview describes another file, so the last result steps aside for it.
  const shown = queued || (!preview && !upload.isPending);
  return (
    <section aria-label={t("markdownimport.import_markdown")}>
      <div className={styles.formField}>
        <label htmlFor={formatId}>{t("markdownimport.source_format")}</label>
        <select
          id={formatId}
          className="field"
          value={format}
          disabled={busy}
          onChange={(event) => {
            setFormat(event.target.value as SourceFormat);
            setPreview(undefined);
            setQueued(false);
            upload.reset();
            importing.reset();
          }}
        >
          <option value="markdown">
            {t("markdownimport.source_markdown")}
          </option>
          {Object.entries(namedSources).map(([value, product]) => (
            <option key={value} value={value}>
              {product}
            </option>
          ))}
        </select>
      </div>
      <p className="muted">{t(`markdownimport.help_${format}`)}</p>
      <p className="muted">{t("markdownimport.preview_help")}</p>
      <label className={styles.filePicker}>
        {t(
          format === "evernote"
            ? "markdownimport.choose_enex"
            : "markdownimport.choose_a_markdown_zip",
        )}
        <input
          className="sr-only"
          type="file"
          accept={format === "evernote" ? ".enex" : ".zip,application/zip"}
          disabled={busy}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) {
              importing.reset();
              upload.mutate({ file, source: format });
            }
            event.target.value = "";
          }}
        />
      </label>
      {upload.isPending && (
        <p role="status">{t("markdownimport.preparing_preview")}</p>
      )}
      {preview && (
        <div>
          <p>
            {t("markdownimport.preview_counts", {
              notes: plural(preview.report.notes, "note"),
              attachments: plural(preview.report.attachments, "attachment"),
              size:
                preview.report.attachment_bytes > 0
                  ? ` (${formatBytes(preview.report.attachment_bytes)})`
                  : "",
            })}
          </p>
          {preview.report.planned && (
            <p>{t("markdownimport.preview_changes", preview.report.planned)}</p>
          )}
          {!!preview.report.unsupported_items && (
            <p>
              {t("markdownimport.unsupported_items", {
                count: preview.report.unsupported_items,
              })}
            </p>
          )}
          {preview.report.missing_links > 0 && (
            <p>
              {t("markdownimport.missing_links", {
                count: preview.report.missing_links,
              })}
            </p>
          )}
          {preview.report.files && (
            <details>
              <summary>{t("import.file_report")}</summary>
              {preview.report.files_truncated && <p>{t("import.truncated")}</p>}
              <ul>
                {preview.report.files.map((file, index) => (
                  <li key={index}>
                    <strong>{file.file}</strong> · {t(`import.${file.outcome}`)}
                    {file.problems.map((problem, at) => (
                      <p key={at}>
                        {t(`import.${problem.reason}`)}
                        {problem.target ? `: ${problem.target}` : ""}
                      </p>
                    ))}
                  </li>
                ))}
              </ul>
              <button
                className="button"
                onClick={() => {
                  const blob = new Blob(
                    [JSON.stringify(preview.report, null, 2)],
                    { type: "application/json" },
                  );
                  const url = URL.createObjectURL(blob);
                  const link = document.createElement("a");
                  link.href = url;
                  link.download = "spunto-import-preview.json";
                  link.click();
                  setTimeout(() => URL.revokeObjectURL(url), 1000);
                }}
              >
                {t("import.download_report")}
              </button>
            </details>
          )}
          <button
            className="primary"
            disabled={busy || queued}
            onClick={() => importing.mutate()}
          >
            {importing.isPending
              ? t("markdownimport.queueing_import")
              : t("markdownimport.import_these_notes")}
          </button>
        </div>
      )}
      {shown && (
        <>
          <div role="status">
            {running && <p>{t("markdownimport.importing")}</p>}
            {job.data?.state === "done" && (
              <>
                {!queued && (
                  <p className="muted">{t("markdownimport.last_import")}</p>
                )}
                <VocabularyOutput value={job.data.report} />
              </>
            )}
          </div>
          {job.data?.state === "failed" && (
            <p className="error" role="alert">
              {t("markdownimport.failed")}
            </p>
          )}
          <ErrorLine error={job.error} onRetry={job.refetch} />
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error.message}
        </p>
      )}
    </section>
  );
}
