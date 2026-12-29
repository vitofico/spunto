import CommandResult from "./CommandResult";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link } from "wouter";
import { api } from "../lib/api";
import { t, useLanguage } from "../lib/i18n";
import { useBrowserOnline, useWorkspaceRole } from "../lib/query";
import type { Args, Note, Plugin } from "../lib/types";
import {
  decisionsPath,
  isDecisionNote,
  isOriginalDecision,
  decisionStatus,
} from "./decisionJournalData";
import { activePlugins, type CommandOrigin, usePlugins } from "./Slots";
import { Dialog } from "./Dialog";
import { askItems } from "./askConversationData";
import styles from "./Feature.module.css";

const journal = "decision-journal";

export function DecisionCommand({
  id,
  args,
  label,
  disabled,
  load,
  primary,
}: {
  id: string;
  args?: Args;
  label: string;
  disabled?: boolean;
  load?: () => Promise<unknown>;
  primary?: boolean;
}) {
  const [origin, setOrigin] = useState<CommandOrigin>();
  const opener = useRef<HTMLButtonElement>(null);
  const result = useMutation({
    networkMode: "always",
    mutationFn: (choice: CommandOrigin) =>
      load
        ? load()
        : api.command(choice.plugin, choice.command, choice.args ?? {}),
  });
  const close = () => {
    setOrigin(undefined);
    result.reset();
  };
  return (
    <>
      <button
        className={primary ? "primary" : "button"}
        ref={opener}
        type="button"
        disabled={disabled}
        onClick={() => {
          const choice = { plugin: journal, command: id, args };
          setOrigin(choice);
          result.mutate(choice);
        }}
      >
        {label}
      </button>
      {origin && (
        <Dialog title={label} onClose={close} opener={opener.current}>
          {result.isPending && <p role="status">{t("plugins.running")}</p>}
          {result.isError && (
            <>
              <p role="alert" className="error">
                {result.error.message}
              </p>
              <button onClick={() => result.mutate(origin)}>
                {t("app.try_again")}
              </button>
            </>
          )}
          {result.isSuccess && (
            <CommandResult
              value={result.data}
              origin={origin}
              onOpenNote={close}
            />
          )}
        </Dialog>
      )}
    </>
  );
}

export function DecisionCapture({ plugin }: { plugin: Plugin | undefined }) {
  useLanguage();
  const online = useBrowserOnline();
  const role = useWorkspaceRole();
  const command = plugin?.contributes?.commands?.find(
    ({ id }) => id === "record-decision",
  );
  return role === "owner" && command ? (
    <DecisionCommand
      id={command.id}
      label={t("plugin.decision-journal.commands.record-decision.title")}
      disabled={!online}
    />
  ) : null;
}

export function DecisionRationale({ note }: { note: Note }) {
  if (!isOriginalDecision(note)) return null;
  const panel = note.annotations.find(
    (item) => item.plugin === journal && item.kind === "panel",
  );
  const text = askItems(panel?.payload)
    .flatMap((item) =>
      item.type === "text" && typeof item.text === "string" ? [item.text] : [],
    )
    .join("");
  return text ? (
    <div>
      <strong>{t("decisions.rationale")}</strong>
      <p className={styles.quote}>{text}</p>
    </div>
  ) : null;
}

export function DecisionNoteActions({
  note,
  editing,
}: {
  note: Note;
  editing: boolean;
}) {
  const language = useLanguage();
  const role = useWorkspaceRole();
  const online = useBrowserOnline();
  const manifest = usePlugins();
  const plugin = activePlugins(manifest.data?.plugins).find(
    (item) => item.id === journal,
  );
  const show = !!plugin && !note.trashed && isDecisionNote(note);
  const detail = useQuery({
    queryKey: ["plugin-panel", journal, note.id, language],
    queryFn: () => api.command(journal, "journal", { note_id: note.id }),
    enabled: show && !editing && online && role === "owner",
    staleTime: 0,
    networkMode: "always",
    refetchOnWindowFocus: false,
    retry: false,
  });
  if (!show || editing) return null;
  const items = askItems(detail.data);
  const [summary, root] = items;
  const originalId =
    root?.type === "notes" && Array.isArray(root.ids) && root.ids[0];
  const status =
    typeof originalId === "string" &&
    summary?.type === "text" &&
    typeof summary.text === "string"
      ? decisionStatus(summary.text)
      : null;
  const original = isOriginalDecision(note);
  if (!original && !status && !detail.isError) return null;
  return (
    <section
      className={styles.decisionTools}
      aria-label={t("plugin.decision-journal.name")}
    >
      {status && <p className={styles.facts}>{status}</p>}
      <DecisionRationale note={note} />
      {!status && detail.isError && (
        <div className={styles.row}>
          <span className="error" role="alert">
            {t("decisions.actions_not_loaded")}
          </span>
          <button
            type="button"
            className="button"
            disabled={detail.isFetching}
            onClick={() => void detail.refetch()}
          >
            {t("app.try_again")}
          </button>
        </div>
      )}
      <div className={styles.row}>
        {status && role === "owner" && (
          <>
            <DecisionCommand
              id="review-decision"
              disabled={!online}
              args={{ note_id: note.id }}
              label={t(
                "plugin.decision-journal.commands.review-decision.title",
              )}
            />
            {original && (
              <DecisionCommand
                key={`${note.id}:${language}`}
                id="journal"
                // Live updates may cancel the status query while the dialog is opening.
                load={online ? undefined : () => Promise.resolve(detail.data)}
                args={{ note_id: note.id }}
                label={t("decisions.review_history")}
              />
            )}
          </>
        )}
        {typeof originalId === "string" && originalId !== note.id && (
          <Link href={`/n/${encodeURIComponent(originalId)}`}>
            {t("decisions.open_original")}
          </Link>
        )}
        <Link href={decisionsPath}>
          {t("plugin.decision-journal.views.journal.title")}
        </Link>
      </div>
    </section>
  );
}
