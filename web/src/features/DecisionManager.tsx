import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { useEffect } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { api } from "../lib/api";
import { useConfirm } from "../components/core/ConfirmDialog";
import { failure, NoteBody } from "../components/core/NoteCard";
import { useToast } from "../components/core/Toast";
import { requestGeneration } from "../lib/identity";
import { t, useLanguage } from "../lib/i18n";
import {
  invalidateContentFor,
  useBrowserOnline,
  useWorkspaceRole,
} from "../lib/query";
import type { Args, Json, Schema } from "../lib/types";
import { askItems } from "./askConversationData";
import CommandResult from "./CommandResult";
import {
  DecisionCapture,
  DecisionCommand,
  DecisionRationale,
} from "./DecisionJournal";
import { NoteReference } from "./Vocabulary";
import { decisionsPath, decisionStatus } from "./decisionJournalData";
import { Dialog } from "./Dialog";
import { recoverFocus } from "./focus";
import { activePlugins, usePlugins } from "./Slots";
import { record } from "./vocabularyData";
import { ErrorLine } from "./SettingsParts";
import styles from "./Feature.module.css";
import journalStyles from "./DecisionManager.module.css";

const journal = "decision-journal";
const statuses = ["open", "reviewed", "closed"];
const assistPath = "/api/v1/note-assist/decisions";
type Source = {
  id: string;
  title: string;
  passage: string;
  supports?: string[];
};
type Draft = {
  draft?: Args;
  message?: string;
  matches: (Source & { version: number; fingerprint: string })[];
  sources?: (Source & { version: number; fingerprint: string })[];
  basis?: { id: string; version: number; fingerprint: string };
};

const referenceTitle = (source: Source) =>
  source.title?.trim() ||
  source.passage?.trim().slice(0, 64) ||
  t("vocabulary.untitled_note");

function Evidence({ sources }: { sources: Source[] }) {
  return (
    <ul>
      {sources.map((source) => (
        <li key={source.id}>
          <Link href={`/n/${encodeURIComponent(source.id)}`}>
            {referenceTitle(source)}
          </Link>
          {source.supports?.includes("reason") && (
            <small> {t("decisions.reason_evidence")}</small>
          )}
          {source.supports?.includes("question") && (
            <small> {t("decisions.form.questions")}</small>
          )}
          <blockquote className={styles.quote}>{source.passage}</blockquote>
        </li>
      ))}
    </ul>
  );
}

function useDecisionAssist() {
  const manifest = usePlugins();
  return activePlugins(manifest.data?.plugins).some(
    (plugin) => plugin.id === "note-assist",
  );
}

function DraftDecision({ noteId }: { noteId?: string }) {
  const [phrase, setPhrase] = useState("");
  const [preview, setPreview] = useState<{
    form: Schema;
    evidence: Args;
    target?: string;
    command: string;
    targetTitle?: string;
  }>();
  const [saved, setSaved] = useState(false);
  const edited = useRef(false);
  const wording = useRef<HTMLInputElement>(null);
  const [confirm, dialog] = useConfirm();
  const online = useBrowserOnline();
  const assist = useDecisionAssist();
  const draft = useMutation({
    mutationFn: async () => {
      const generation = requestGeneration();
      const result = await api.request<Draft>(assistPath, {
        method: "POST",
        body: { phrase, ...(noteId ? { note_id: noteId } : {}) },
      });
      if (generation !== requestGeneration())
        throw new DOMException("Workspace changed", "AbortError");
      return result;
    },
  });
  const prepare = useMutation({
    mutationFn: async ({
      candidate,
      target = noteId,
    }: {
      candidate: Draft;
      target?: string;
    }) => {
      const command = target ? "review-decision" : "record-decision";
      const updating = !!target && !noteId;
      const values: Args = updating
        ? { outcome: phrase, status: "open" }
        : target
          ? (candidate.draft ?? (phrase ? { outcome: phrase } : {}))
          : { ...candidate.draft, decision: phrase };
      const generation = requestGeneration();
      const form = await api.command(
        journal,
        command,
        target ? { note_id: target } : {},
      );
      if (generation !== requestGeneration())
        throw new DOMException("Workspace changed", "AbortError");
      if (!record(form) || form.type !== "form" || !record(form.schema))
        throw new Error(t("decisions.resume_manually"));
      const schema = form.schema as Schema;
      const match = updating
        ? candidate.matches.find((item) => item.id === target)
        : undefined;
      const evidence = Object.fromEntries(
        [
          ...(candidate.sources ?? []),
          ...(candidate.basis ? [candidate.basis] : []),
          ...(match ? [match] : []),
        ].map((source) => [
          source.id,
          { version: source.version, fingerprint: source.fingerprint },
        ]),
      );
      return {
        command,
        target,
        targetTitle: match ? referenceTitle(match) : undefined,
        form: {
          ...schema,
          properties: Object.fromEntries(
            Object.entries(schema.properties ?? {}).map(([key, field]) => {
              const value = values[key];
              return [
                key,
                typeof value === "string"
                  ? { ...field, default: value }
                  : field,
              ];
            }),
          ),
        },
        evidence,
      };
    },
    onSuccess: (next) => {
      edited.current = false;
      setSaved(false);
      setPreview(next);
    },
  });
  const back = async (opener: HTMLElement) => {
    if (
      !saved &&
      edited.current &&
      !(await confirm({
        opener,
        title: t("decisions.discard_edits"),
        body: t("decisions.discard_edits_body"),
        confirmLabel: t("writing.discard"),
        danger: true,
      }))
    )
      return;
    setPreview(undefined);
    requestAnimationFrame(() => wording.current?.focus());
  };
  const prepared = useMemo(
    () =>
      preview
        ? {
            value: { type: "form", schema: preview.form },
            origin: {
              plugin: journal,
              command: preview.command,
              args: {
                ...(preview.target ? { note_id: preview.target } : {}),
                ...(Object.keys(preview.evidence).length
                  ? { evidence: preview.evidence as Json }
                  : {}),
              },
            },
          }
        : undefined,
    [preview],
  );
  const source = draft.data;
  const length = [...phrase].length;
  const blocked =
    !online ||
    draft.isPending ||
    prepare.isPending ||
    (!noteId && !phrase.trim()) ||
    length > 500;
  return (
    <section
      className={journalStyles.draft}
      aria-label={t("decisions.assisted_draft")}
    >
      {!noteId && <h2>{t("decisions.assisted_draft")}</h2>}
      {!preview && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (blocked) return;
            setPreview(undefined);
            if (assist) draft.mutate();
            else {
              draft.reset();
              prepare.mutate({ candidate: { matches: [] } });
            }
          }}
        >
          <label>
            {t(noteId ? "decisions.since_focus" : "decisions.phrase")}
            <input
              ref={wording}
              className="field"
              value={phrase}
              onChange={(event) => {
                setPhrase(event.target.value);
                draft.reset();
                prepare.reset();
              }}
              disabled={draft.isPending || prepare.isPending}
              aria-invalid={
                length > 500 || (!noteId && length > 0 && !phrase.trim())
              }
              required={!noteId}
            />
          </label>
          {length > 0 && (
            <small className={length > 500 ? "error" : "muted"}>
              {length} / 500
            </small>
          )}
          <div className={styles.row}>
            <button className="primary" type="submit" disabled={blocked}>
              {t(noteId ? "decisions.what_happened" : "decisions.continue")}
            </button>
            {assist && !noteId && !draft.isError && !source && (
              <button
                type="button"
                disabled={blocked}
                onClick={() => prepare.mutate({ candidate: { matches: [] } })}
              >
                {t("thinking.wording")}
              </button>
            )}
          </div>
        </form>
      )}
      {!assist && (
        <p>
          <Link href="/settings/plugins/note-assist">
            {t("decisions.enable_assist")}
          </Link>
        </p>
      )}
      {draft.isPending && <p role="status">{t("plugins.running")}</p>}
      {draft.isError && <p role="alert">{draft.error.message}</p>}
      {source?.message && <p role="status">{source.message}</p>}
      {!preview && !!source?.matches.length && (
        <>
          <h3>
            {t("decisions.related_decisions")} · {source.matches.length}
          </h3>
          <ul>
            {source.matches.map((match) => (
              <li key={match.id}>
                <button
                  disabled={blocked}
                  onClick={() =>
                    prepare.mutate({ candidate: source, target: match.id })
                  }
                >
                  {t("decisions.update_match", {
                    title: referenceTitle(match),
                  })}
                </button>
                <blockquote className={styles.quote}>
                  {match.passage}
                </blockquote>
              </li>
            ))}
          </ul>
        </>
      )}
      {source?.sources?.length ? (
        <details open>
          <summary>
            {t("decisions.evidence")} · {source.sources.length}
          </summary>
          <Evidence sources={source.sources} />
        </details>
      ) : null}
      {source && !preview && (
        <button
          disabled={!online || prepare.isPending}
          onClick={() => prepare.mutate({ candidate: source })}
        >
          {t(
            noteId
              ? source.draft
                ? "decisions.review_outcome_draft"
                : "decisions.record_outcome"
              : source.draft
                ? "decisions.review_distinct_draft"
                : "decisions.use_wording",
          )}
        </button>
      )}
      {!preview && draft.isError && (
        <button
          disabled={blocked}
          onClick={() => prepare.mutate({ candidate: { matches: [] } })}
        >
          {t(noteId ? "decisions.record_outcome" : "decisions.use_wording")}
        </button>
      )}
      {prepare.isError && <p role="alert">{prepare.error.message}</p>}
      {preview && (
        <>
          {preview.targetTitle && (
            <h3>
              {t("decisions.update_match", { title: preview.targetTitle })}
            </h3>
          )}
          {prepared && (
            <CommandResult
              {...prepared}
              onFormEdit={() => {
                edited.current = true;
              }}
              onDecisionSaved={() => {
                setSaved(true);
                setPhrase("");
                draft.reset();
              }}
            />
          )}
          {!(saved && noteId) && (
            <button onClick={(event) => void back(event.currentTarget)}>
              {t(
                saved
                  ? "decisions.record_another"
                  : "decisions.back_to_wording",
              )}
            </button>
          )}
          {dialog}
        </>
      )}
    </section>
  );
}

function DecisionLink({ id, reason }: { id: string; reason?: string }) {
  const note = useQuery({
    queryKey: ["note", id],
    queryFn: () => api.note(id),
    retry: false,
  });
  return (
    <Link
      className={styles.noteRef}
      href={`/decisions/${encodeURIComponent(id)}`}
    >
      <span>
        {note.data
          ? note.data.title || t("vocabulary.untitled_note")
          : t(
              note.isError
                ? "vocabulary.note_unavailable"
                : "suggestionpreview.loading_note",
            )}
      </span>{" "}
      <small>{reason}</small>
    </Link>
  );
}

export default function DecisionManager({ noteId }: { noteId?: string }) {
  useLanguage();
  const online = useBrowserOnline();
  const role = useWorkspaceRole();
  const client = useQueryClient();
  const toast = useToast();
  const [location, navigate] = useLocation();
  const manifest = usePlugins();
  const plugin = activePlugins(manifest.data?.plugins).find(
    (item) => item.id === journal,
  );
  const [draft, setDraft] = useState(false);
  // The filters live in the address, so Back from a decision finds the same list.
  const filters = useSearch();
  const applied = new URLSearchParams(noteId ? "" : filters);
  const query = (applied.get("q") ?? "").trim().slice(0, 200);
  const status = statuses.find((value) => value === applied.get("status"));
  const due = applied.get("due") === "1";
  const [search, setSearch] = useState(query);
  useEffect(() => setSearch(query), [query]);
  useEffect(() => {
    setPages([]);
    setOutcomePages([]);
  }, [filters, noteId]);
  const [pages, setPages] = useState<string[]>([]);
  const [outcomePages, setOutcomePages] = useState<string[]>([]);
  const cursor = pages.at(-1);
  const outcomeCursor = outcomePages.at(-1);
  const dialogOpener = useRef<HTMLElement | null>(null);
  const [trash, setTrash] = useState(false);
  const allowed = role === "owner" && !!plugin;
  const assist = useDecisionAssist();
  const original = useQuery({
    queryKey: ["note", noteId],
    queryFn: () => api.note(noteId!),
    enabled: allowed && !!noteId && online,
    retry: false,
  });
  const unread = original.isLoadingError ? original.error : null;
  const [major, minor] = (plugin?.version ?? "").split(".").map(Number);
  const upgraded = major > 1 || (major === 1 && minor >= 1);
  const args: Args = {
    ...(noteId ? { note_id: noteId } : {}),
    ...(upgraded
      ? {
          manager: true,
          ...(query ? { query } : {}),
          ...(status ? { status } : {}),
          ...(due ? { due: true } : {}),
        }
      : {}),
    ...(cursor ? { cursor } : {}),
    ...(outcomeCursor ? { outcome_cursor: outcomeCursor } : {}),
  };
  const result = useQuery({
    queryKey: ["notes", "decision-journal", args],
    queryFn: () => api.command(journal, "journal", args),
    enabled: allowed && online,
    retry: false,
    // Paging or filtering keeps the list on screen, but never another decision's data.
    placeholderData: (previous, last) =>
      online && (last?.queryKey[2] as Args | undefined)?.note_id === noteId
        ? previous
        : undefined,
  });
  const turning = result.isPlaceholderData;
  const results = useRef<HTMLUListElement>(null);
  const turned = useRef(false);
  const turn = (change: () => void) => {
    if (turning) return;
    turned.current = true;
    change();
  };
  useEffect(() => {
    if (!turned.current || turning) return;
    turned.current = false;
    // The last page has no button for the next one, which may have held the focus.
    recoverFocus(results.current);
  });
  const remove = useMutation({
    mutationFn: () => api.flags(noteId!, { trashed: true }),
    onSuccess: () => {
      void invalidateContentFor(client);
      navigate(decisionsPath);
      toast.show({
        message: t("notecard.moved_to_trash"),
        actionLabel: t("settingsplugins.undo"),
        onAction: () =>
          void api
            .flags(noteId!, { trashed: false })
            .then(() => invalidateContentFor(client))
            .catch((error) => toast.show({ message: failure(error) })),
      });
    },
  });
  const criteria = (change: Record<string, string>) => {
    const next = new URLSearchParams(filters);
    for (const [key, value] of Object.entries(change))
      if (value) next.set(key, value);
      else next.delete(key);
    setPages([]);
    navigate(location + (next.size ? "?" + next : ""), {
      replace: true,
      state: history.state,
    });
  };
  const items = askItems(result.data);
  const refs =
    !noteId && items[0]?.type === "notes" && Array.isArray(items[0].items)
      ? items[0].items.filter(record)
      : [];
  const summary =
    noteId && items[0]?.type === "text" ? String(items[0].text) : "";
  const outcomes =
    noteId && items[2]?.type === "notes" && Array.isArray(items[2].items)
      ? items[2].items.filter(record)
      : [];
  const reviewable =
    !!noteId &&
    items.some((item) => item.type === "notes") &&
    !!original.data &&
    !original.data.trashed;
  const watch = items.find(
    (item) => record(item.args) && item.args.operation === "watch",
  );
  const schedule = items.find(
    (item) => record(item.args) && item.args.operation === "schedule",
  );
  const moreOutcomes = items.find(
    (item) => record(item.args) && typeof item.args.outcome_cursor === "string",
  );
  const next = items.find(
    (item) =>
      item.type === "command" &&
      item.id === "journal" &&
      record(item.args) &&
      item.args.cursor,
  );
  return (
    <div className={styles.review + " " + journalStyles.journal}>
      {noteId && <Link href={decisionsPath}>{t("decisions.all")}</Link>}
      <h1 className="page-title">
        {reviewable
          ? original.data?.title || t("vocabulary.untitled_note")
          : t("plugin.decision-journal.views.journal.title")}
      </h1>
      {!allowed ? (
        <p>{t("decisions.manager_unavailable")}</p>
      ) : (
        <>
          {!online && <p>{t("decisions.reconnect")}</p>}
          {!noteId && (
            <>
              {!upgraded && <DecisionCapture plugin={plugin} />}
              {upgraded && (
                <>
                  <DraftDecision />
                  <h2 className={journalStyles.heading}>
                    {t("thinking.filters")}
                  </h2>
                  <form
                    className={journalStyles.filters}
                    onSubmit={(event) => {
                      event.preventDefault();
                      criteria({ q: search.trim() });
                    }}
                  >
                    <div className={journalStyles.line}>
                      <label>
                        {t("decisions.search")}
                        <input
                          className="field"
                          value={search}
                          onChange={(event) => setSearch(event.target.value)}
                          maxLength={200}
                        />
                      </label>
                      <button className="button" type="submit">
                        {t("app.search")}
                      </button>
                    </div>
                    <div className={journalStyles.line}>
                      <label>
                        {t("decisions.status_filter")}
                        <select
                          className="field"
                          value={status ?? ""}
                          onChange={(event) =>
                            criteria({ status: event.target.value })
                          }
                        >
                          <option value="">{t("settingsplugins.all")}</option>
                          {statuses.map((value) => (
                            <option key={value} value={value}>
                              {t(`decisions.status.${value}`)}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className={journalStyles.due}>
                        <input
                          type="checkbox"
                          checked={due}
                          onChange={(event) =>
                            criteria({ due: event.target.checked ? "1" : "" })
                          }
                        />{" "}
                        {t("decisions.only_due")}
                      </label>
                    </div>
                    {(status || search || query || due) && (
                      <button
                        className="button"
                        type="button"
                        onClick={() => {
                          setSearch("");
                          criteria({ q: "", status: "", due: "" });
                        }}
                      >
                        {t("thinking.reset")}
                      </button>
                    )}
                  </form>
                  {query && search.trim() !== query && (
                    <p className="muted">{t("thinking.applied", { query })}</p>
                  )}
                </>
              )}
            </>
          )}
          {(result.isLoading || original.isLoading) && (
            <p role="status">
              {t(noteId ? "suggestionpreview.loading_note" : "plugins.running")}
            </p>
          )}
          <ErrorLine
            error={result.error ?? unread}
            onRetry={() => {
              if (result.isError) void result.refetch();
              if (unread) void original.refetch();
            }}
          />
          {noteId ? (
            reviewable && original.data ? (
              <article>
                <p className={styles.facts}>{decisionStatus(summary)}</p>
                <NoteBody note={original.data} preview />
                <DecisionRationale note={original.data} />
                <div className={styles.row}>
                  {upgraded && assist ? (
                    <button
                      className="primary"
                      disabled={!online}
                      onClick={(event) => {
                        dialogOpener.current = event.currentTarget;
                        setDraft(true);
                      }}
                    >
                      {t("decisions.what_happened")}
                    </button>
                  ) : (
                    <DecisionCommand
                      id="review-decision"
                      label={t("decisions.record_outcome")}
                      args={{ note_id: noteId }}
                      disabled={!online}
                      primary
                    />
                  )}
                  {upgraded && assist && (
                    <DecisionCommand
                      id="review-decision"
                      label={t("decisions.manual_outcome")}
                      args={{ note_id: noteId }}
                      disabled={!online}
                    />
                  )}
                </div>
                <h2>{t("decisions.review_history")}</h2>
                {outcomes.length ? (
                  <ul ref={results} tabIndex={-1} aria-busy={turning}>
                    {outcomes.map(
                      (item) =>
                        typeof item.id === "string" && (
                          <li key={item.id}>
                            <NoteReference
                              id={item.id}
                              reason={
                                typeof item.reason === "string"
                                  ? decisionStatus(item.reason)
                                  : undefined
                              }
                            />
                          </li>
                        ),
                    )}
                  </ul>
                ) : (
                  <p>{t("decisions.no_outcomes")}</p>
                )}
                {outcomeCursor && (
                  <div className={styles.row}>
                    <span>
                      {t("thinking.page", { n: outcomePages.length + 1 })}
                    </span>
                    <button
                      aria-disabled={turning}
                      onClick={() => turn(() => setOutcomePages([]))}
                    >
                      {t("decisions.first_page")}
                    </button>
                    {outcomePages.length > 1 && (
                      <button
                        aria-disabled={turning}
                        onClick={() =>
                          turn(() =>
                            setOutcomePages((history) => history.slice(0, -1)),
                          )
                        }
                      >
                        {t("thinking.previous")}
                      </button>
                    )}
                  </div>
                )}
                {moreOutcomes &&
                  record(moreOutcomes.args) &&
                  typeof moreOutcomes.args.outcome_cursor === "string" && (
                    <button
                      aria-disabled={turning}
                      onClick={() =>
                        turn(() =>
                          setOutcomePages([
                            ...outcomePages,
                            String((moreOutcomes.args as Args).outcome_cursor),
                          ]),
                        )
                      }
                    >
                      {t("decisions.more_outcomes")}
                    </button>
                  )}
                <div className={styles.row}>
                  <button
                    onClick={() =>
                      navigate(`/n/${encodeURIComponent(noteId)}`, {
                        state: { edit: true },
                      })
                    }
                  >
                    {t("decisions.edit_original")}
                  </button>
                  <Link href={`/n/${encodeURIComponent(noteId)}`}>
                    {t("decisions.open_original")}
                  </Link>
                  {watch && typeof watch.title === "string" && (
                    <DecisionCommand
                      id="journal"
                      label={watch.title}
                      args={watch.args as Args}
                      disabled={!online}
                    />
                  )}
                  {schedule && (
                    <DecisionCommand
                      id="journal"
                      label={t("decisions.review_settings")}
                      args={schedule.args as Args}
                      disabled={!online}
                    />
                  )}
                </div>
                <hr />
                <div className={styles.row}>
                  <button
                    className="danger"
                    disabled={!online}
                    onClick={(event) => {
                      dialogOpener.current = event.currentTarget;
                      setTrash(true);
                    }}
                  >
                    {t("decisions.trash")}
                  </button>
                </div>
              </article>
            ) : (
              result.isSuccess && original.isSuccess && <p>{summary}</p>
            )
          ) : (
            <>
              {items[0]?.type === "text" && <p>{String(items[0].text)}</p>}
              {refs.length > 0 && (
                <p role="status" className="muted">
                  {t("thinking.results", { n: refs.length })}
                  {(cursor || next) &&
                    " · " + t("thinking.page", { n: pages.length + 1 })}
                </p>
              )}
              <ul ref={results} tabIndex={-1} aria-busy={turning}>
                {refs.map((item) =>
                  typeof item.id === "string" ? (
                    <li key={item.id}>
                      <DecisionLink
                        id={item.id}
                        reason={
                          typeof item.reason === "string"
                            ? decisionStatus(item.reason)
                            : undefined
                        }
                      />
                    </li>
                  ) : null,
                )}
              </ul>
              {cursor && (
                <button
                  aria-disabled={turning}
                  onClick={() => turn(() => setPages([]))}
                >
                  {t("decisions.first_page")}
                </button>
              )}
              {pages.length > 1 && (
                <button
                  aria-disabled={turning}
                  onClick={() =>
                    turn(() => setPages((history) => history.slice(0, -1)))
                  }
                >
                  {t("thinking.previous")}
                </button>
              )}
              {next &&
                record(next.args) &&
                typeof next.args.cursor === "string" && (
                  <button
                    aria-disabled={turning}
                    onClick={() =>
                      turn(() =>
                        setPages([
                          ...pages,
                          String((next.args as Args).cursor),
                        ]),
                      )
                    }
                  >
                    {t("decisions.more_decisions")}
                  </button>
                )}
            </>
          )}
        </>
      )}
      {draft && (
        <Dialog
          title={t(
            noteId ? "decisions.what_happened" : "decisions.assisted_draft",
          )}
          onClose={() => setDraft(false)}
          opener={dialogOpener.current}
        >
          <DraftDecision noteId={noteId} />
        </Dialog>
      )}
      {trash && (
        <Dialog
          title={t("decisions.trash")}
          onClose={() => setTrash(false)}
          opener={dialogOpener.current}
        >
          <strong>
            {original.data?.title || t("vocabulary.untitled_note")}
          </strong>
          <p>{t("decisions.trash_explanation")}</p>
          {remove.isError && <p role="alert">{remove.error.message}</p>}
          <button
            className="danger"
            onClick={() => remove.mutate()}
            disabled={!online || remove.isPending}
          >
            {t("decisions.trash")}
          </button>
        </Dialog>
      )}
    </div>
  );
}
