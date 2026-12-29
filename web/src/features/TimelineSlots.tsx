import { useManifest } from "../lib/query";
import { getLanguage, t, useLanguage } from "../lib/i18n";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { api, REVIEW_LIMIT } from "../lib/api";
import { isBundledPlugin } from "../lib/localizePlugins";
import { NoteBody } from "../components/core/NoteCard";
import { useToast } from "../components/core/Toast";
import type { Note, Plugin } from "../lib/types";
import { outputText } from "./vocabularyData";
import { countOf } from "./format";
import styles from "./Feature.module.css";

export function usePlugins() {
  return useManifest();
}
export function supportsNotePicker(plugin: Plugin) {
  const [major, minor] = plugin.version.split(".").map(Number);
  return major > 1 || (major === 1 && minor >= 1);
}
export function activePlugins(plugins: Plugin[] | undefined) {
  return (plugins ?? [])
    .filter((p) => p.state === undefined || p.state === "enabled")
    .sort((a, b) => a.position - b.position);
}
export function visibleSuggestions(
  note: Pick<Note, "suggestions">,
  plugins: Plugin[],
) {
  const ids = new Set(
    activePlugins(plugins)
      .filter((p) => p.id !== "links" || supportsNotePicker(p))
      .map((p) => p.id),
  );
  const counts = new Map<string, number>();
  return (note.suggestions ?? []).filter(
    (s) =>
      s.status === "pending" &&
      ids.has(s.plugin) &&
      (counts.set(s.plugin, (counts.get(s.plugin) ?? 0) + 1).get(s.plugin) ??
        0) <= 3,
  );
}
export function ReviewLine() {
  useLanguage();
  const manifest = usePlugins();
  const active = new Set(
    activePlugins(manifest.data?.plugins).map((p) => p.id),
  );
  const query = useQuery({
    queryKey: ["suggestions", "review"],
    queryFn: () => api.suggestions("review"),
    enabled: active.size > 0,
  });
  const count =
    query.data?.suggestions.filter(
      (s) => s.status === "pending" && active.has(s.plugin),
    ).length ?? 0;
  const full = (query.data?.suggestions.length ?? 0) >= REVIEW_LIMIT;
  return count >= 3 ? (
    <p className={styles.reviewLine}>
      {t("count.suggestion", { count: countOf(count, full) })} ·{" "}
      <Link href="/review">{t("review.review")}</Link>
    </p>
  ) : null;
}

export function EntryMeta({ note }: { note: Note }) {
  useLanguage();
  const manifest = usePlugins();
  for (const plugin of activePlugins(manifest.data?.plugins)) {
    const annotation = note.annotations?.find(
      (a) => a.plugin === plugin.id && a.kind === "meta",
    );
    if (annotation) {
      let text = outputText(annotation.payload);
      if (isBundledPlugin(plugin)) {
        const progress =
          plugin.id === "tasks" && /^(\d+) of (\d+) done$/.exec(text);
        const duration =
          plugin.id === "link-enrichment" && /^(\d+) min read$/.exec(text);
        if (progress)
          text = t("pluginui.task_progress", {
            done: Number(progress[1]),
            total: Number(progress[2]),
          });
        if (duration)
          text = t("pluginui.reading_time", { count: Number(duration[1]) });
      }
      text = [...text].slice(0, 24).join("");
      if (text) return <span className={styles.meta}>{text}</span>;
    }
  }
  return null;
}
export function DailySlip() {
  useLanguage();
  const manifest = usePlugins();
  const client = useQueryClient();
  const toast = useToast();
  const query = useQuery({
    queryKey: ["slip"],
    queryFn: () =>
      api.request<{
        slip: {
          plugin_id: string;
          note_id: string;
          payload: unknown;
          note: Note;
          updated_at: string;
        } | null;
      }>("/api/v1/slip"),
    enabled: !!manifest.data?.plugins.some((p) => p.contributes?.slip),
  });
  const dismiss = useMutation({
    mutationFn: ({
      plugin_id,
      note_id,
    }: {
      plugin_id: string;
      note_id: string;
    }) =>
      api.request("/api/v1/slip/dismiss", {
        method: "POST",
        body: { plugin_id, note_id },
      }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ["slip"] }),
  });
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ["slip"] });
    void client.invalidateQueries({ queryKey: ["notes"] });
  };
  const archive = useMutation({
    mutationFn: ({ id, archived }: { id: string; archived: boolean }) =>
      api.flags(id, { archived }),
    onSuccess: (_, { id, archived }) => {
      refresh();
      if (archived)
        toast.show({
          message: t("slots.archived"),
          actionLabel: t("settingsplugins.undo"),
          onAction: () => archive.mutate({ id, archived: false }),
        });
    },
    onError: (error) => toast.show({ message: error.message }),
  });
  const slip = query.data?.slip;
  if (!slip || !manifest.data?.plugins.some((p) => p.id === slip.plugin_id))
    return null;
  return (
    <section className={styles.slip}>
      <p className="overline">
        {t("slots.from_your_notes")}{" "}
        {new Date(slip.note.created_at).toLocaleDateString(getLanguage(), {
          dateStyle: "long",
        })}
      </p>
      <blockquote>
        <NoteBody note={slip.note} clamp />
      </blockquote>
      <div className={styles.row}>
        <Link href={`/n/${encodeURIComponent(slip.note_id)}`}>
          {t("slots.open")}
        </Link>
        <button
          disabled={archive.isPending}
          onClick={() => archive.mutate({ id: slip.note_id, archived: true })}
        >
          {t("app.archive")}
        </button>
        <button
          aria-label={t("slots.not_today")}
          disabled={dismiss.isPending}
          onClick={() => dismiss.mutate(slip)}
        >
          ×
        </button>
      </div>
      {dismiss.error && (
        <p role="alert" className="error">
          {dismiss.error.message}
        </p>
      )}
    </section>
  );
}
export function operatorPlugin(plugin: Plugin) {
  return (
    plugin.origin === "operator" ||
    plugin.source_kind === "folder" ||
    plugin.source_kind === "entrypoint"
  );
}

export function libraryCommandAvailable(
  plugins: Plugin[] | undefined,
  pluginId: string,
  commandId: string,
) {
  return activePlugins(plugins).some(
    (plugin) =>
      plugin.id === pluginId &&
      !operatorPlugin(plugin) &&
      plugin.contributes?.commands?.some((command) => command.id === commandId),
  );
}
