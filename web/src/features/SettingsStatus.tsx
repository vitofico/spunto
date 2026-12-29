import { localizeCatalog } from "../lib/localizePlugins";
import { getLanguage, t, useLanguage } from "../lib/i18n";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { api } from "../lib/api";
import { useDocumentTitle } from "../lib/useDocumentTitle";
import type { AICapability, AIHealth, VectorStatus } from "../lib/types";
import styles from "./Feature.module.css";
import { AIHealthResults } from "./AISettings";
import { formatBytes, formatWhen, humanize, plural } from "./format";
import { ErrorLine } from "./SettingsParts";
import { capabilityNames } from "./SettingsPlugins";
import { pluginDiagnostic } from "./pluginDiagnostics";
const pluginStates: () => Record<string, string> = () => ({
  enabled: t("settingsplugins.on_3"),
  disabled: t("aisettings.off"),
  available: t("aisettings.off"),
  waiting: t("settingsstatus.waiting_for_a_requirement"),
  failed: t("settingsstatus.paused_after_failed_runs"),
  removed: t("settingsstatus.removed"),
});
function duration(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  return days
    ? plural(days, "day")
    : hours
      ? plural(hours, "hour")
      : plural(minutes, "minute");
}
export function StatusPage() {
  useLanguage();
  useDocumentTitle(t("aisettings.server_status"));
  const query = useQuery({ queryKey: ["status"], queryFn: api.status });
  const catalog = useQuery({
    queryKey: ["catalog"],
    queryFn: api.catalog,
    select: (data) => localizeCatalog(data),
  });
  const retry = useMutation({
    mutationFn: api.retryJobs,
    onSuccess: () => query.refetch(),
  });
  const plugin = (id: string) => catalog.data?.plugins.find((p) => p.id === id);
  const name = (id: string) => plugin(id)?.name ?? humanize(id);
  const data = query.data;
  const progress = data?.job_progress;
  const ai = data?.ai as
    | {
        enabled: boolean;
        capabilities: string[];
        health: AIHealth[];
        indexing?: VectorStatus;
        stats?: {
          plugin_id: string;
          capability: string;
          outcome: string;
          n: number;
        }[];
      }
    | undefined;
  const database = data?.database;
  const backup = data?.backup;
  const jobs = data?.jobs;
  const plugins = data?.plugins;
  // A paused plugin starts its failed jobs again when it is switched on.
  const canRetry = (id: string) =>
    id === "core" || plugins?.some((p) => p.id === id && p.state === "enabled");
  return (
    <div className={styles.status}>
      <h1>{t("aisettings.server_status")}</h1>
      {query.isPending ? (
        <p>{t("settingsstatus.loading_status")}</p>
      ) : (
        <ErrorLine error={query.error} onRetry={query.refetch} />
      )}
      {data && (
        <>
          <p className="muted">
            Spunto {String(data?.version)} {t("settingsstatus.database_schema")}{" "}
            {String(data?.schema)}
            {data?.backend === "sqlite"
              ? " · SQLite"
              : data?.backend === "postgres"
                ? " · PostgreSQL"
                : ""}
          </p>
          <dl className={styles.counts}>
            {[
              [
                t("review.notes"),
                (database?.notes ?? 0).toLocaleString(getLanguage()),
              ],
              [
                t("settingsstatus.private_notes"),
                (database?.private_notes ?? 0).toLocaleString(getLanguage()),
              ],
              [
                t("settingsstatus.in_trash"),
                (database?.trashed_notes ?? 0).toLocaleString(getLanguage()),
              ],
              [
                database?.size_kind === "note_rows"
                  ? t("settingsstatus.note_text_estimate")
                  : t("settingsstatus.database_size"),
                formatBytes(database?.size_bytes ?? 0),
              ],
              [
                t("settingsstatus.running_for"),
                duration(Number(data?.uptime_seconds ?? 0)),
              ],
            ].map(([title, value]) => (
              <div key={title}>
                <dt>{title}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <h2>{t("settingsstatus.backup")}</h2>
          <p>
            {backup?.managed
              ? t("settingsstatus.backups_are_managed_by_the_host")
              : backup?.last_at
                ? t("settingsstatus.last_backup_value1_value2_ago", {
                    value1: formatWhen(backup.last_at),
                    value2: duration(
                      Math.round((backup.age_hours ?? 0) * 3600),
                    ),
                  })
                : t("settingsstatus.no_backup_yet")}
          </p>
          {!!backup?.incomplete && (
            <p className="notice" role="status">
              {t("settingsstatus.incomplete", { count: backup.incomplete })}
            </p>
          )}
          <h2>{t("settings.ai")}</h2>
          <p>
            {ai?.enabled
              ? ai.capabilities
                  .map(
                    (capability) =>
                      capabilityNames()[
                        capability.replace("ai.", "") as AICapability
                      ]?.[0] ?? humanize(capability.replace("ai.", "")),
                  )
                  .join(" · ")
              : t("aisettings.ai_is_off")}
          </p>
          <AIHealthResults rows={ai?.health ?? []} />
          {ai?.indexing && (
            <p className="muted">
              {ai.indexing.available
                ? `${plural(ai.indexing.chunks, "embedding_chunk")}`
                : t("settingsstatus.vector_index_unavailable")}
              {ai.indexing.enabled
                ? t("settingsstatus.indexing_on")
                : t("settingsstatus.indexing_paused")}
            </p>
          )}
          {!!ai?.stats?.length && <h3>{t("settingsstatus.ai_use")}</h3>}
          {ai?.stats?.map((stat, index) => (
            <p className={styles.facts} key={index}>
              {name(stat.plugin_id)} ·{" "}
              {capabilityNames()[
                stat.capability.replace("ai.", "") as AICapability
              ]?.[0] ?? humanize(stat.capability)}{" "}
              · {humanize(stat.outcome)}: {stat.n.toLocaleString(getLanguage())}
            </p>
          ))}
          <Link href="/settings/ai">{t("settingsplugins.ai_settings")}</Link>
          <h2>{t("settingsstatus.plugins_and_jobs")}</h2>
          {plugins?.map((p) => (
            <p className="muted" key={p.id}>
              {name(p.id)} · {pluginStates()[p.state] ?? humanize(p.state)}
              {p.last_error
                ? ` · ${pluginDiagnostic(plugin(p.id), p.last_error)}`
                : ""}
            </p>
          ))}
          {progress?.map((item) => (
            <section key={item.plugin_id}>
              <h3>{name(item.plugin_id)}</h3>
              <p>
                {t("jobs.counts", {
                  runnable: item.runnable_count,
                  scheduled: item.scheduled_count,
                  running: item.running_count,
                  dead: item.dead_count,
                })}
              </p>
              {item.oldest_runnable_age_seconds !== null && (
                <p>
                  {t("jobs.age", {
                    duration: duration(item.oldest_runnable_age_seconds),
                  })}
                </p>
              )}
              <p>
                {t("jobs.last_success", {
                  date: item.last_success_at
                    ? formatWhen(item.last_success_at)
                    : t("jobs.never"),
                })}
              </p>
              {item.next_retry_at && (
                <p>
                  {t("jobs.next_retry", {
                    date: formatWhen(item.next_retry_at),
                  })}
                </p>
              )}
              {item.last_error && (
                <p>{t("jobs.last_failure", { code: item.last_error })}</p>
              )}
              {item.dead_count > 0 && canRetry(item.plugin_id) && (
                <button
                  aria-disabled={retry.isPending}
                  onClick={() => {
                    if (!retry.isPending) retry.mutate(item.plugin_id);
                  }}
                >
                  {t("jobs.retry_failed")}
                </button>
              )}
              {retry.variables === item.plugin_id && (
                <ErrorLine error={retry.error} />
              )}
            </section>
          ))}
          {jobs?.map((j, i) => (
            <p className={styles.facts} key={i}>
              {name(j.plugin_id)} · {plural(j.count, "job")}{" "}
              {humanize(j.status).toLowerCase()}
            </p>
          ))}
          <h2>{t("collaboration.access")}</h2>
          <p className="muted">
            {plural(
              Array.isArray(data?.credentials) ? data.credentials.length : 0,
              "active_credential",
            )}
            .
          </p>
          <button
            aria-disabled={query.isFetching}
            onClick={() => {
              if (!query.isFetching) void query.refetch();
            }}
          >
            {query.isFetching
              ? t("settingsstatus.refreshing")
              : t("settingsstatus.refresh_status")}
          </button>
          <p role="status" className={styles.facts}>
            {t("settingsstatus.updated", {
              when: new Date(query.dataUpdatedAt).toLocaleString(
                getLanguage(),
                { dateStyle: "medium", timeStyle: "medium" },
              ),
            })}
          </p>
        </>
      )}
    </div>
  );
}
