import { useExport } from "./useExport";
import { localizeCatalog } from "../lib/localizePlugins";
import { t, useLanguage } from "../lib/i18n";
import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { api } from "../lib/api";
import { useWorkspaceRole } from "../lib/query";
import { useToast } from "../components/core/Toast";
import { useConfirm } from "../components/core/ConfirmDialog";
import styles from "./Feature.module.css";
import { MarkdownImport } from "./MarkdownImport";
import { plural } from "./format";
import { ErrorLine } from "./SettingsParts";
import {
  PermissionDialog,
  pluginCanEnable,
  usePluginActions,
} from "./SettingsPlugins";
export function Data() {
  useLanguage();
  const catalog = useQuery({
    queryKey: ["catalog"],
    queryFn: api.catalog,
    select: (data) => localizeCatalog(data),
  });
  const owner = useWorkspaceRole() === "owner";
  const status = useQuery({
    queryKey: ["status"],
    queryFn: api.status,
    enabled: owner,
  });
  const client = useQueryClient();
  const toast = useToast();
  const [confirm, dialog] = useConfirm();
  const [enable, setEnable] = useState(false);
  const enabler = useRef<HTMLButtonElement>(null);
  const [exclude, setExclude] = useState(false);
  const [report, setReport] = useState<string>();
  const download = useExport(undefined, exclude, setReport);
  const action = usePluginActions();
  const importer = catalog.data?.plugins.find(
    (plugin) => plugin.id === "markdown-import",
  );
  const count = status.data?.database?.trashed_notes;
  const deletion = useMutation({
    mutationFn: (revision: string) => api.emptyTrash(revision),
    onSuccess: () => {
      toast.show({ message: t("settingsdata.trash_emptied") });
      for (const key of ["notes", "status", "labels"])
        void client.invalidateQueries({ queryKey: [key] });
    },
  });
  return (
    <>
      <h1>{t("settings.data")}</h1>
      <h2>{t("settingsdata.export")}</h2>
      <p className="muted">
        {t("settingsdata.all_your_notes_as_markdown_their_metadata_and")}
      </p>
      <label className={styles.row}>
        <input
          type="checkbox"
          checked={exclude}
          disabled={download.busy}
          onChange={(e) => {
            setExclude(e.target.checked);
            setReport(undefined);
          }}
        />
        {t("transfer.exclude")}
      </label>
      {exclude && <p className="muted">{t("transfer.quotes")}</p>}
      {report && <p role="status">{report}</p>}
      <div className={styles.row}>
        <button
          className="primary"
          disabled={download.busy}
          onClick={() => void download.start()}
        >
          {t("settingsdata.export_notes")}
        </button>
        {download.canStream && (
          <button
            disabled={download.busy}
            onClick={() => void download.start(true)}
          >
            {t("transfer.direct")}
          </button>
        )}
      </div>
      {download.progress}
      <h2 id="import-notes">{t("markdownimport.import_markdown")}</h2>
      {!owner ? (
        <p className="muted">{t("settings.owner_manages")}</p>
      ) : importer?.state === "enabled" ? (
        <MarkdownImport />
      ) : importer && importer.state !== "removed" ? (
        <>
          <p className="muted">
            {t("settingsdata.import_explanation", { plugin: importer.name })}
          </p>
          {importer.pinned_by_env ? (
            <p className={styles.facts}>
              {t("settingsdata.set_in_the_environment_off")}
            </p>
          ) : (
            <button
              ref={enabler}
              disabled={!pluginCanEnable(importer)}
              onClick={() => {
                action.reset();
                setEnable(true);
              }}
            >
              {t("settingsdata.turn_on_plugin", { plugin: importer.name })}
            </button>
          )}
        </>
      ) : catalog.isPending ? (
        <p className="muted">{t("settingsplugins.loading_plugins")}</p>
      ) : !catalog.data ? (
        <ErrorLine error={catalog.error} onRetry={catalog.refetch} />
      ) : (
        <p className="muted">
          {t("settingsdata.markdown_import_is_not_available_on_this_server")}
        </p>
      )}
      <h2>{t("app.trash")}</h2>
      {owner && (count !== undefined || status.isPending) && (
        <p className="muted">
          {count === undefined
            ? t("settingsstatus.loading_status")
            : t("settingsdata.trash_count", { count })}
        </p>
      )}
      <div className={styles.row}>
        <Link href="/trash">{t("settingsdata.open_trash")}</Link>
        {owner && !!count && (
          <button
            className="danger"
            disabled={deletion.isPending}
            onClick={async (e) => {
              const opener = e.currentTarget;
              try {
                const preview = await api.trashPreview();
                if (
                  await confirm({
                    opener,
                    title: t("settingsdata.delete_value1_for_good", {
                      value1: plural(preview.count, "note"),
                    }),
                    body: t(
                      "settingsdata.this_permanently_deletes_value1_and_their_attachments_this",
                      { value1: plural(preview.count, "trashed_note") },
                    ),
                    confirmLabel: t("settingsdata.delete_value1", {
                      value1: plural(preview.count, "note"),
                    }),
                    danger: true,
                  })
                )
                  deletion.mutate(preview.revision);
              } catch (error) {
                toast.show({
                  message:
                    error instanceof Error
                      ? error.message
                      : t("settingsdata.export_failed"),
                });
              }
            }}
          >
            {t("settingsdata.empty_trash")}
          </button>
        )}
      </div>
      <ErrorLine error={status.error} onRetry={status.refetch} />
      <ErrorLine error={deletion.error} />
      {dialog}
      {enable && importer && pluginCanEnable(importer) && (
        <PermissionDialog
          plugin={importer}
          opener={enabler.current}
          onClose={() => setEnable(false)}
          busy={action.isPending}
          error={action.error}
          onEnable={() =>
            action.mutate(
              { plugin: importer, on: true },
              { onSuccess: () => setEnable(false) },
            )
          }
        />
      )}
    </>
  );
}
