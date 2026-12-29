import { Link } from "wouter";
import { useBrowserOnline, useWorkspaceRole, useOwner } from "../lib/query";
import { NoteReference } from "./Vocabulary";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../lib/api";
import { isUnavailable } from "../lib/errors";
import { ErrorLine } from "./SettingsParts";
import { t, useLanguage } from "../lib/i18n";
import { isBundledPlugin } from "../lib/localizePlugins";
import type { Annotation, Args, Note, Plugin } from "../lib/types";
import { askItems, askSources } from "./askConversationData";
import { plural } from "./format";
import { activePlugins, usePlugins } from "./Slots";
import { VocabularyOutput } from "./Vocabulary";
import styles from "./Feature.module.css";

function storedPanel(plugin: Plugin, annotation?: Annotation) {
  if (
    !annotation ||
    !isBundledPlugin(plugin) ||
    plugin.id !== "link-enrichment"
  )
    return annotation?.payload;
  // The second paragraph is the host-generated estimate, following the source link.
  return askItems(annotation.payload).map((item) =>
    item.type === "markdown" && typeof item.html === "string"
      ? {
          ...item,
          html: item.html.replace(
            /^(<p><a [^\n]+<\/a><\/p>\s*<p>)(\d+) min read(<\/p>)/,
            (_, before, count: string, after) =>
              `${before}${t("pluginui.reading_time", { count: Number(count) })}${after}`,
          ),
        }
      : item,
  );
}

function PanelSection({
  plugin,
  note,
  annotation,
}: {
  plugin: Plugin;
  note: Note;
  annotation?: Annotation;
}) {
  const language = useLanguage();
  const role = useWorkspaceRole();
  const online = useBrowserOnline();
  const panel = plugin.contributes?.panel as
    { title?: string; mode?: string; route?: string } | undefined;
  const excludedInput =
    (note.private || note.machine) &&
    plugin.permissions.some((permission) => permission.startsWith("ai."));
  const [opened, setOpened] = useState(() => {
    try {
      return localStorage.getItem(`spunto-panel-${plugin.id}`) === "open";
    } catch {
      return false;
    }
  });
  const command = useMutation({
    mutationFn: ({ id, args }: { id: string; args: Args }) =>
      api.command(plugin.id, id, args),
    onSuccess: (result, { id, args }) =>
      window.dispatchEvent(
        new CustomEvent("spunto:command-result", {
          detail: {
            value: result,
            origin: { plugin: plugin.id, command: id, args },
          },
        }),
      ),
  });
  const query = useQuery({
    queryKey: ["plugin-panel", plugin.id, note.id, note.version, language],
    queryFn: ({ signal }) => api.pluginPanel(plugin.id, note.id, signal),
    enabled: panel?.mode === "live" && online && !excludedInput,
    retry: false,
  });
  const output =
    panel?.mode === "live" && excludedInput
      ? undefined
      : (storedPanel(plugin, annotation) ?? query.data);
  if (!output) return null;
  const count = askItems(output).reduce((total, item) => {
    const notes = item.ids ?? item.items;
    return (
      total + (item.type === "notes" && Array.isArray(notes) ? notes.length : 1)
    );
  }, 0);
  if (!count) return null;
  return (
    <details
      open={opened}
      onToggle={(event) => {
        const open = event.currentTarget.open;
        setOpened(open);
        try {
          localStorage.setItem(
            `spunto-panel-${plugin.id}`,
            open ? "open" : "closed",
          );
        } catch {}
      }}
    >
      <summary>
        {panel?.title ?? plugin.name} · {plural(count, "item")}
      </summary>
      {plugin.id === "related" &&
      role === "owner" &&
      isBundledPlugin(plugin) &&
      askSources(output).length ? (
        askSources(output).map((source) => (
          <RelatedSource key={source.id} seed={note} id={source.id} />
        ))
      ) : (
        <VocabularyOutput
          value={output}
          displayText={
            annotation && plugin.id === "voice-memos" && isBundledPlugin(plugin)
              ? (text) => {
                  const match = /^Recording (\d+:\d{2})$/.exec(text);
                  return match
                    ? t("pluginui.recording_duration", { duration: match[1] })
                    : text;
                }
              : undefined
          }
          allow={["text", "markdown", "notes", "command"]}
          onCommand={
            command.isPending
              ? undefined
              : (id, args) => command.mutate({ id, args })
          }
        />
      )}
      {command.isPending && <p role="status">{t("plugins.running")}</p>}
      {command.isError && (
        <p role="alert" className="error">
          {command.error.message}
        </p>
      )}
    </details>
  );
}
export function NotePanel({ note }: { note: Note }) {
  useLanguage();
  const manifest = usePlugins();
  // Backlinks live in the note's own Linked notes block, next to the links it makes.
  const plugins = activePlugins(manifest.data?.plugins).filter(
    (p) =>
      p.id !== "links" &&
      p.id !== "decision-journal" &&
      (p.contributes?.panel ||
        note.annotations?.some((a) => a.plugin === p.id && a.kind === "panel")),
  );
  if (!plugins.length) return null;
  return (
    <aside className={styles.panel} aria-label={t("slots.about_this_note")}>
      {plugins.map((p) => (
        <PanelSection
          key={p.id}
          plugin={p}
          note={note}
          annotation={note.annotations?.find(
            (a) => a.plugin === p.id && a.kind === "panel",
          )}
        />
      ))}
    </aside>
  );
}

export function RelatedSource({ seed, id }: { seed: Note; id: string }) {
  const [open, toggle] = useState(false);
  const owner = useOwner();
  const query = useQuery({
    queryKey: [
      "plugin-panel",
      "related",
      "passage",
      owner,
      seed.id,
      seed.version,
      id,
    ],
    gcTime: 0,
    enabled: open,
    retry: false,
    queryFn: async ({ signal }) => {
      const args = new URLSearchParams({ note_id: seed.id, target_id: id });
      const passage = await api.request<{
        id: string;
        excerpt: string;
        paragraph: number | null;
        version: number;
      }>("/api/v1/plugins/related/passage?" + args, { signal });
      const current = await api.note(id, signal);
      if (
        passage.id !== current.id ||
        passage.version !== current.version ||
        current.private ||
        current.machine ||
        current.trashed
      )
        return null;
      const source = passage.paragraph
        ? current.body.split(/\n\s*\n/)[passage.paragraph - 1]
        : undefined;
      const line = passage.excerpt.trim().split("\n", 1)[0].trim();
      const start = source?.indexOf(line) ?? -1;
      return {
        ...passage,
        range: start >= 0 && line ? [start, line.length] : undefined,
      };
    },
  });
  const match = query.isSuccess && !query.isFetching ? query.data : null;
  return (
    <div>
      <NoteReference id={id} />
      <details onToggle={(e) => toggle(e.currentTarget.open)}>
        <summary className="button">{t("related.why")}</summary>
        {open &&
          (query.isFetching ? (
            <p>{t("note.opening_note")}</p>
          ) : match ? (
            <>
              <blockquote>{match.excerpt}</blockquote>
              <Link
                state={{ passageRange: match.range }}
                href={
                  "/n/" +
                  encodeURIComponent(id) +
                  (match.paragraph
                    ? "?paragraph=" +
                      match.paragraph +
                      "&revision=" +
                      match.version
                    : "")
                }
              >
                {match.paragraph
                  ? t("related.jump", { number: match.paragraph })
                  : t("slots.open_note")}
              </Link>
            </>
          ) : query.error && !isUnavailable(query.error) ? (
            <ErrorLine error={query.error} onRetry={query.refetch} />
          ) : (
            <p>{t("vocabulary.note_unavailable")}</p>
          ))}
      </details>
    </div>
  );
}
