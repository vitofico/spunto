import { AIUsageEstimate } from "./AIUsageEstimate";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Icon } from "../components/core/Icon";
import { Link } from "wouter";
import { api } from "../lib/api";
import { ApiError } from "../lib/errors";
import { requestGeneration } from "../lib/identity";
import {
  subscribeOwner,
  useBrowserOnline,
  useManifest,
  useWorkspaceRole,
} from "../lib/query";
import { getLanguage, t, useLanguage } from "../lib/i18n";
import type { Args } from "../lib/types";
import { VocabularyOutput, NoteReference, NoteTab } from "./Vocabulary";
import { outputText } from "./vocabularyData";
import {
  askAnswer,
  askAnswerSave,
  askContinuation,
  askSaveExpiry,
  askSources,
  askWriteAction,
  askNoteActionOptions,
  supportsConversationalAsk,
} from "./askConversationData";
import { AskWriteActions } from "./AskWriteActions";
import { CopyButton } from "./CopyButton";
import { recoverFocus } from "./focus";
import styles from "./Feature.module.css";
import chatStyles from "./AskConversation.module.css";

type Turn = { id: number; question: string; value: unknown };
/** Asking again with the same handle can't succeed after these. */
const staleCodes = [
  "ask_collection_changed",
  "ask_conversation_expired",
  "ask_conversation_changed",
];
export default function AskConversation({
  value,
  question = "",
  onDismiss,
  page = false,
  backLink,
  collectionId,
}: {
  value: unknown;
  question?: string;
  onDismiss?: () => void;
  page?: boolean;
  backLink?: ReactNode;
  collectionId?: string;
}) {
  useLanguage();
  const manifest = useManifest();
  const workspaceRole = useWorkspaceRole();
  const catalog = useQuery({
    queryKey: ["catalog"],
    queryFn: api.catalog,
    enabled: page && workspaceRole === "owner",
  });
  const client = useQueryClient();
  const [turns, setTurns] = useState<Turn[]>(
    value === undefined ? [] : [{ id: 0, question, value }],
  );
  const limitId = useId();
  const contextLimited = turns.length > 8;
  const input = useRef<HTMLTextAreaElement>(null);
  const latest = useRef<HTMLElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  const online = useBrowserOnline();
  const plugin = manifest.data?.plugins.find((p) => p.id === "ask");
  const canContinue = !!plugin?.contributes?.commands?.some(
    (command) => command.id === "clear-conversation",
  );
  const modern =
    page && canContinue && !!supportsConversationalAsk(plugin?.version);
  const canStop =
    canContinue && !!supportsConversationalAsk(plugin?.version, 4);
  const canWrite =
    canContinue &&
    !collectionId &&
    askNoteActionOptions(manifest.data?.plugins, workspaceRole).note_actions ===
      true;
  const limit = modern ? 2000 : 500;
  const [draft, setDraft] = useState("");
  const draftLength = [...draft.trim()].length;
  const start = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<{
    model: string;
    localOnly: boolean;
  }>();
  const chatModel = selection?.model ?? "";
  const [notesOnly, setNotesOnly] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [failure, setFailure] = useState<{
    question: string;
    error: string;
    stale?: boolean;
  } | null>(null);
  const continuation = useRef(askContinuation(value));
  const generation = useRef(requestGeneration());
  const revision = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const alive = useRef(true);
  const enabled =
    manifest.data?.plugins.some(
      (p) => p.id === "ask" && (p.state === undefined || p.state === "enabled"),
    ) ?? true;
  const models = useQuery({
    queryKey: ["ask-models", generation.current],
    queryFn: api.askModels,
    enabled: modern && enabled && workspaceRole === "owner",
    retry: false,
    staleTime: 60_000,
  });
  const clearHandle = (args: Args | undefined) => {
    if (args && generation.current === requestGeneration())
      void api
        .command("ask", "clear-conversation", {
          conversation_id: args.conversation_id,
        })
        .catch(() => {});
  };
  const discard = (keepDraft = false) => {
    revision.current++;
    controller.current?.abort();
    clearHandle(continuation.current);
    continuation.current = undefined;
    setTurns([]);
    // A retained prompt must keep its model and local-only constraint together.
    if (!keepDraft || !draft) setSelection(undefined);
    if (!keepDraft) setDraft("");
    setPending(null);
    setFailure(null);
  };
  useEffect(() => {
    alive.current = true;
    const unsubscribe = subscribeOwner(() => {
      if (generation.current !== requestGeneration()) discard();
    });
    return () => {
      alive.current = false;
      revision.current++;
      controller.current?.abort();
      // StrictMode rehearses effect cleanup before immediately setting it up again.
      // Delay server invalidation so only an actual departure destroys the handle.
      const handle = continuation.current;
      queueMicrotask(() => {
        if (!alive.current) clearHandle(handle);
      });
      unsubscribe();
    };
  }, []);
  useEffect(() => {
    if (!enabled) discard();
  }, [enabled]);
  useEffect(() => {
    if (!page || !scroll.current) return;
    if (pending) scroll.current.scrollTop = scroll.current.scrollHeight;
    else if (failure) alert.current?.scrollIntoView({ block: "nearest" });
    else latest.current?.scrollIntoView({ block: "start" });
  }, [page, pending, turns, failure]);
  const answering = useRef(false);
  useEffect(() => {
    // On a touch screen, focus would cover the new answer with the keyboard.
    if (
      answering.current &&
      !pending &&
      window.matchMedia?.("(pointer: fine)").matches
    )
      recoverFocus(input.current);
    answering.current = !!pending;
  }, [pending]);
  if (collectionId && !modern)
    return (
      <div>
        {backLink}
        <p role="status">{t("ask.collection_unavailable")}</p>
      </div>
    );
  async function submit(question: string) {
    if (
      !enabled ||
      models.isLoading ||
      pending ||
      failure?.stale ||
      !online ||
      generation.current !== requestGeneration()
    )
      return;
    const attempt = ++revision.current;

    const abort = new AbortController();
    controller.current = abort;
    setPending(question);
    setFailure(null);
    setDraft("");
    try {
      if (canContinue && !continuation.current) {
        const started = await api.command("ask", "ask", {
          start: true,
          ...(!collectionId &&
            askNoteActionOptions(manifest.data?.plugins, workspaceRole)),
          ...(modern && { conversational: true }),
          ...(collectionId && { collection_id: collectionId }),
        });
        const handle = askContinuation(started);
        if (!handle) throw new Error(outputText(started) || t("ask.failed"));
        if (
          !alive.current ||
          attempt !== revision.current ||
          generation.current !== requestGeneration()
        ) {
          clearHandle(handle);
          return;
        }
        continuation.current = handle;
      }
      const args = {
        ...continuation.current,
        question,
        ...(selection && {
          chat_model: selection.model,
          ...(selection.localOnly && { chat_model_local_only: true }),
        }),
        ...(modern && notesOnly && { notes_only: true }),
      };
      const result = await api.request("/api/v1/plugins/ask/commands/ask", {
        method: "POST",
        body: args,
        signal: abort.signal,
      });
      if (
        !alive.current ||
        attempt !== revision.current ||
        generation.current !== requestGeneration()
      ) {
        // A stopped question leaves its conversation open; a discarded one doesn't.
        const late = askContinuation(result);
        if (late?.conversation_id !== continuation.current?.conversation_id)
          clearHandle(late);
        return;
      }
      continuation.current = askContinuation(result);
      setTurns((prior) =>
        [...prior, { id: attempt, question, value: result }].slice(-20),
      );
    } catch (error) {
      if (
        alive.current &&
        attempt === revision.current &&
        !abort.signal.aborted
      ) {
        const code = error instanceof ApiError ? error.code : "";
        setDraft(question);
        setFailure({
          question,
          error:
            code === "ask_collection_changed"
              ? t("ask.collection_changed")
              : error instanceof Error
                ? error.message
                : t("ask.failed"),
          stale: staleCodes.includes(code),
        });
      }
    } finally {
      void client.invalidateQueries({ queryKey: ["ai-estimate"] });
      if (alive.current && attempt === revision.current) setPending(null);
    }
  }
  /** Drop only the pending question: earlier turns and the conversation stay. */
  async function stop() {
    if (!pending) return;
    const question = pending;
    const attempt = ++revision.current;
    controller.current?.abort();
    input.current?.focus();
    const handle = continuation.current;
    if (handle)
      try {
        const freed = await api.command("ask", "clear-conversation", {
          conversation_id: handle.conversation_id,
          stop: true,
        });
        if (attempt === revision.current)
          continuation.current = askContinuation(freed) ?? handle;
      } catch {
        // The next question reports what is wrong with the conversation.
      }
    if (!alive.current || attempt !== revision.current) return;
    setPending(null);
    setDraft(question);
  }
  const startOver = () => {
    discard(true);
    requestAnimationFrame(() => input.current?.focus());
  };
  const defaultOption = models.data && (
    <option value="">
      {t("ask.default_model", { model: models.data.default_model })}
    </option>
  );
  const empty = turns.length === 0 && !pending;
  const starters = empty && (
    <div className={chatStyles.starters} aria-label={t("ask.try_message")}>
      <p className="muted">{t("ask.try_message")}</p>
      {(["ask", ...(canWrite ? ["create", "edit"] : [])] as const).map(
        (kind) => (
          <button
            key={kind}
            type="button"
            aria-label={`${t(`ask.starter_${kind}`)}: ${t(`ask.example_${kind}`)}`}
            disabled={!enabled || !!draft.trim()}
            onClick={() => {
              if (draft.trim()) return;
              setDraft(t(`ask.example_${kind}`));
              input.current?.focus();
            }}
          >
            <Icon
              name={
                kind === "ask" ? "search" : kind === "create" ? "add" : "edit"
              }
            />
            <strong>{t(`ask.starter_${kind}`)}</strong>
            <span>{t(`ask.example_${kind}`)}</span>
          </button>
        ),
      )}
    </div>
  );
  const Heading = page ? "h1" : "h2";
  const introduction = (
    <>
      <Heading>{t("plugin.ask.name")}</Heading>
      {(!page || empty) && (
        <p>
          {t(
            collectionId
              ? "ask.collection_intro"
              : modern
                ? "ask.discussion_intro"
                : canWrite
                  ? "ask.intro"
                  : "ask.intro_readonly",
          )}
        </p>
      )}
    </>
  );
  const destination = catalog.data?.plugins.find((item) => item.id === "ask")
    ?.ai_destinations?.chat;
  const externalHost =
    models.data && Array.isArray(models.data.external_models)
      ? (chatModel
          ? models.data.external_models.includes(chatModel)
          : models.data.external) && models.data.host
      : destination?.leaves_network &&
        (destination.host ?? destination.profile);
  return (
    <section
      className={page ? chatStyles.page : styles.result}
      aria-label={t("ask.conversation")}
    >
      <header className={chatStyles.header}>
        {page ? backLink : <div>{introduction}</div>}
        <button onClick={startOver}>
          <Icon name="add" /> {t("ask.new_conversation")}
        </button>
      </header>
      <div className={page ? chatStyles.transcript : undefined} ref={scroll}>
        {page && (
          <div
            ref={start}
            tabIndex={-1}
            className={empty ? chatStyles.welcome : chatStyles.threadTitle}
          >
            <span className={chatStyles.mark}>
              <Icon name="ask" />
            </span>
            <div>{introduction}</div>
          </div>
        )}
        <AIUsageEstimate action="ask" />
        {page && starters}
        {page ? (
          <div className={chatStyles.conversationInfo}>
            <details className={chatStyles.temporary}>
              <summary>{t("ask.temporary_title")}</summary>
              <p>{t("ask.temporary")}</p>
            </details>
            {modern &&
              workspaceRole === "owner" &&
              empty &&
              !draft &&
              !failure && (
                <Link href="/settings/ai">
                  <Icon name="tune" />
                  {t("ask.model_settings")}
                </Link>
              )}
          </div>
        ) : (
          <p className={chatStyles.temporary}>{t("ask.temporary")}</p>
        )}
        <div role="log" aria-live="polite" aria-busy={pending !== null}>
          {turns.map((turn, index) => (
            <article
              key={turn.id}
              tabIndex={-1}
              ref={turn.id === turns.at(-1)?.id ? latest : undefined}
            >
              {turn.question && (
                <>
                  <h3 className={chatStyles.question}>{turn.question}</h3>
                  <MessageActions
                    message={turn.question}
                    number={index + 1}
                    reuse={
                      enabled && !draft && !pending
                        ? () => {
                            setDraft(turn.question);
                            input.current?.focus();
                          }
                        : undefined
                    }
                  />
                </>
              )}
              {!askWriteAction(turn.value) && (
                <VocabularyOutput
                  value={askAnswer(turn.value)}
                  allow={["text", "markdown"]}
                />
              )}
              {!askWriteAction(turn.value) &&
                askSources(turn.value).length > 0 &&
                (page ? (
                  <details className={chatStyles.sources}>
                    <summary>
                      {t("ask.sources")} · {askSources(turn.value).length}
                    </summary>
                    <Retrieval
                      value={turn.value}
                      retry={
                        turn.question &&
                        !pending &&
                        !draft.trim() &&
                        online &&
                        enabled
                          ? () => void submit(turn.question)
                          : undefined
                      }
                    />
                    <ol>
                      {askSources(turn.value).map((source, i) => (
                        <li key={source.id}>
                          <NoteReference {...source} keepConversation />
                        </li>
                      ))}
                    </ol>
                  </details>
                ) : (
                  <>
                    <h4>{t("ask.sources")}</h4>
                    <Retrieval
                      value={turn.value}
                      retry={
                        turn.question &&
                        !pending &&
                        !draft.trim() &&
                        online &&
                        enabled
                          ? () => void submit(turn.question)
                          : undefined
                      }
                    />
                    <ol>
                      {askSources(turn.value).map((source, i) => (
                        <li key={`${source.id}-${i}`}>
                          <NoteReference {...source} keepConversation />
                        </li>
                      ))}
                    </ol>
                  </>
                ))}
              <TurnActions
                value={turn.value}
                onRevise={() => {
                  if (!draft.trim()) setDraft(turn.question);
                  input.current?.focus();
                }}
                current={() =>
                  alive.current &&
                  enabled &&
                  generation.current === requestGeneration()
                }
              />
            </article>
          ))}
          {pending && (
            <>
              <h3 className={chatStyles.question}>{pending}</h3>
              <p role="status">{t("ask.writing")}</p>
            </>
          )}
        </div>
        {failure && (
          <div role="alert" ref={alert}>
            <p className="error">{failure.error}</p>
            {failure.stale ? (
              <button onClick={startOver}>{t("ask.new_conversation")}</button>
            ) : (
              draft === failure.question && (
                <>
                  <p>{t("ask.retry_hint")}</p>
                  <button
                    disabled={!online || !enabled || models.isLoading}
                    onClick={() => void submit(failure.question)}
                  >
                    {t("ask.retry")}
                  </button>
                </>
              )
            )}
          </div>
        )}
        {page && turns.length > 1 && (
          <button
            className={chatStyles.latest}
            onClick={() => {
              scroll.current?.scrollTo(0, 0);
              start.current?.focus({ preventScroll: true });
            }}
          >
            {t("thinking.top")}
          </button>
        )}
        {turns.length > 0 && !pending && (
          <button
            type="button"
            className={chatStyles.latest}
            onClick={() => {
              latest.current?.scrollIntoView({ block: "start" });
              latest.current?.focus({ preventScroll: true });
            }}
          >
            {t("ask.view_latest")}
          </button>
        )}
      </div>
      {contextLimited && (
        <p id={limitId} className={chatStyles.contextLimit} role="status">
          {t("ask.context_limit")}
        </p>
      )}
      <form
        className={chatStyles.composer}
        onSubmit={(event) => {
          event.preventDefault();
          if (draft.trim() && draftLength <= limit) void submit(draft.trim());
        }}
      >
        {page && externalHost && (
          <p className={chatStyles.provider}>
            {t("ask.external_provider", {
              host: externalHost,
            })}
          </p>
        )}
        <label>
          <span className={page ? "sr-only" : undefined}>
            {t("ask.message")}
          </span>
          <textarea
            ref={input}
            data-modal-initial
            placeholder={t(
              canWrite ? "ask.message_placeholder" : "ask.question_placeholder",
            )}
            autoFocus
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            disabled={!enabled}
            readOnly={!!pending}
            aria-busy={!!pending}
            aria-describedby={contextLimited ? limitId : undefined}
            aria-invalid={draftLength > limit}
            aria-keyshortcuts="Control+Enter Meta+Enter"
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                (event.ctrlKey || event.metaKey) &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                if (!event.repeat && draftLength > 0 && draftLength <= limit)
                  void submit(draft.trim());
              }
            }}
            rows={page ? 2 : 3}
          />
        </label>
        {!page && starters}
        {draftLength > 0 && draftLength <= limit && (
          <small className="muted">
            {draftLength} / {limit}
          </small>
        )}
        {draftLength > limit && (
          <p role="alert">
            {t(modern ? "ask.message_limit" : "ask.question_limit")}{" "}
            {t("thinking.over", { n: draftLength - limit })}
          </p>
        )}
        <div className={chatStyles.composerActions}>
          {modern && !!models.data?.models?.length && (
            <label
              className={chatStyles.model}
              title={
                turns.length > 0 && models.data.models.length > 1
                  ? t("thinking.locked")
                  : undefined
              }
            >
              <Icon name="tune" />
              <span className="sr-only">{t("ask.chat_model")}</span>
              <select
                className="field"
                value={chatModel}
                disabled={!!pending || !!failure || turns.length > 0}
                onChange={(event) => {
                  const model = event.target.value;
                  setSelection(
                    model
                      ? {
                          model,
                          localOnly:
                            !models.data.external_models.includes(model),
                        }
                      : undefined,
                  );
                }}
              >
                {models.data.external ? (
                  <optgroup label={t("thinking.external")}>
                    {defaultOption}
                  </optgroup>
                ) : (
                  defaultOption
                )}
                {models.data.models
                  .filter((model) => model !== models.data.default_model)
                  .map((model) => (
                    <option key={model} value={model}>
                      {model}
                      {models.data.external_models?.includes(model)
                        ? " · " + t("thinking.external")
                        : ""}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {modern &&
            models.data &&
            models.data.models?.length > 1 &&
            turns.length > 0 && (
              <small className={"muted " + chatStyles.locked}>
                {t("thinking.locked")}
              </small>
            )}
          {modern && (
            <label className={chatStyles.onlyNotes}>
              <input
                type="checkbox"
                checked={notesOnly}
                disabled={!!pending}
                onChange={(e) => setNotesOnly(e.target.checked)}
              />
              {t("ask.only_notes")}
            </label>
          )}
          {!online && <p role="status">{t("ask.offline")}</p>}
          {pending && canStop ? (
            <button
              key="stop"
              type="button"
              className="primary"
              onClick={() => void stop()}
            >
              {t("ask.stop")}
            </button>
          ) : (
            <button
              key="send"
              className="primary"
              disabled={
                !enabled ||
                models.isLoading ||
                !!pending ||
                !!failure?.stale ||
                !draft.trim() ||
                draftLength > limit ||
                !online
              }
            >
              <Icon name="send" /> <span>{t("ask.send")}</span>
            </button>
          )}
        </div>
      </form>
      {onDismiss && (
        <button
          onClick={() => {
            discard();
            onDismiss();
          }}
        >
          {t("slots.back")}
        </button>
      )}
    </section>
  );
}
function MessageActions({
  number,
  message,
  reuse,
}: {
  number: number;
  message: string;
  reuse?: () => void;
}) {
  return (
    <details className={chatStyles.messageActions}>
      <summary>{t("thinking.turn", { n: number })}</summary>
      <CopyButton text={message} label={t("thinking.copy")} />
      <button
        disabled={!reuse}
        onClick={(event) => {
          event.currentTarget.closest("details")?.removeAttribute("open");
          reuse?.();
        }}
      >
        {t("thinking.reuse")}
      </button>
    </details>
  );
}
function TurnActions({
  value,
  onRevise,
  current,
}: {
  value: unknown;
  onRevise: () => void;
  current: () => boolean;
}) {
  const client = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<unknown>();
  const [error, setError] = useState("");
  const save = askAnswerSave(value);
  const expiry = askSaveExpiry(value);
  const answer = askAnswer(value);
  const prose = answer.filter((item) => item.type === "markdown");
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!Number.isFinite(expiry)) return;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [expiry]);
  const expired = Number.isFinite(expiry) && now >= expiry;
  const action = askWriteAction(value);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return (
    <>
      {!action && (
        <footer>
          <CopyButton
            text={outputText(prose.length ? prose : answer)}
            label={t("slots.copy_text")}
          />
          {save && (
            <button
              disabled={saving || !!saved || expired}
              onClick={async () => {
                if (!current()) return;
                setSaving(true);
                setError("");
                try {
                  const result = await api.command("ask", "save-answer", save);
                  if (alive.current && current()) {
                    if (askSources(result).length) {
                      setSaved(result);
                      void client.invalidateQueries({ queryKey: ["notes"] });
                    } else setError(outputText(result) || t("ask.failed"));
                  }
                } catch (error) {
                  if (alive.current && current())
                    setError(
                      error instanceof Error ? error.message : t("ask.failed"),
                    );
                } finally {
                  if (alive.current && current()) setSaving(false);
                }
              }}
            >
              {saved
                ? t("slots.saved_as_note")
                : saving
                  ? t("app.saving")
                  : t("slots.save_as_note")}
            </button>
          )}
          {save && Number.isFinite(expiry) && (
            <p className="muted" role="status">
              {expired
                ? t("ask.save_expired")
                : t("ask.save_until", {
                    date: new Date(expiry).toLocaleTimeString(getLanguage()),
                  })}
            </p>
          )}
          {askSources(saved).map((source) => (
            <NoteTab key={source.id} id={source.id}>
              {t("slots.open_note")}
            </NoteTab>
          ))}
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
        </footer>
      )}
      {action && (
        <AskWriteActions
          initial={action}
          preview={value}
          onRevise={onRevise}
          current={() => alive.current && current()}
        />
      )}
    </>
  );
}

export function Retrieval({
  value,
  retry,
}: {
  value: unknown;
  retry?(): void;
}) {
  const retrieval = (
    value as {
      retrieval?: {
        semantic: string;
        collection: boolean;
        prior_citations: boolean;
      };
    } | null
  )?.retrieval;
  if (!retrieval) return null;
  return (
    <div className="muted">
      {retrieval.semantic === "unavailable" ? (
        <>
          {t("ask.noSemantic")}{" "}
          {retry && (
            <button type="button" className="button" onClick={retry}>
              {t("ask.retry")}
            </button>
          )}
        </>
      ) : retrieval.semantic === "available" ? (
        t("ask.semanticAvailable")
      ) : null}
      {retrieval.prior_citations && <p>{t("ask.priorSources")}</p>}
      {retrieval.collection && <p>{t("ask.collectionSources")}</p>}
    </div>
  );
}
