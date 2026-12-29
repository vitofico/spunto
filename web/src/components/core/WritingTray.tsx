import { NoteDiff } from "./NoteDiff";
import { copyText } from "../../features/copy";
import { useQuery } from "@tanstack/react-query";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { libraryCommandAvailable } from "../../features/TimelineSlots";
import { supportsConversationalAsk } from "../../features/askConversationData";
import { api } from "../../lib/api";
import {
  acceptsWritingTarget,
  applyWritingSuggestion,
  writingReplacement,
  writingSections,
  writingSourceTooLong,
  writingTarget,
  type EditorSnapshot,
  type WritingAction,
  type WritingTarget,
} from "./draftWritingRanges";
import { ApiError } from "../../lib/errors";
import { requestGeneration } from "../../lib/identity";
import { t } from "../../lib/i18n";
import {
  useBrowserOnline,
  useManifest,
  useOwner,
  useWorkspaceRole,
} from "../../lib/query";
import { Icon, type IconName } from "./Icon";
import styles from "./DraftWriting.module.css";

const writingGlyphs = {
  writing: (
    <path d="M10 3 11.9 8.1 17 10 11.9 11.9 10 17 8.1 11.9 3 10 8.1 8.1ZM18.5 13.5 19.7 16.3 22.5 17.5 19.7 18.7 18.5 21.5 17.3 18.7 14.5 17.5 17.3 16.3Z" />
  ),
  polish: (
    <path d="M3.5 19 15.5 7 18.5 10 6.5 22ZM12 10.5l3 3M6 3v5M3.5 5.5h5M19 2v4M17 4h4M19 15v5M16.5 17.5h5" />
  ),
  develop: (
    <path d="M3.5 5h17M3.5 10h10M3.5 15h10M3.5 20h10M19 10v10m-3-3 3 3 3-3" />
  ),
};

function WritingIcon({ name }: { name: keyof typeof writingGlyphs }) {
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {writingGlyphs[name]}
    </svg>
  );
}

const actions = [
  { id: "polish", icon: "polish", label: "writing.polish" },
  { id: "develop", icon: "develop", label: "writing.develop" },
  { id: "write", icon: "edit", label: "writing.help" },
  { id: "translate", icon: "translate", label: "writing.translate" },
] as const satisfies readonly {
  id: WritingAction;
  icon: IconName | keyof typeof writingGlyphs;
  label: string;
}[];

type WritingJob = {
  action: WritingAction;
  target: WritingTarget;
  instruction?: string;
};
type Stage =
  | { kind: "actions" }
  | { kind: "prompt"; job: WritingJob }
  | { kind: "pending"; job: WritingJob }
  | { kind: "ready"; target: WritingTarget; text: string; protected: boolean }
  | { kind: "failed"; job: WritingJob; error?: ApiError };

type WritingProps = {
  editor: RefObject<HTMLTextAreaElement | null>;
  body: string;
  enabled: boolean;
  onApply: (text: string, caret: number) => void;
  anchor: HTMLElement;
};

function readEditor(field: HTMLTextAreaElement): EditorSnapshot {
  return {
    text: field.value,
    start: field.selectionStart,
    end: field.selectionEnd,
    direction: field.selectionDirection ?? "none",
  };
}

export type WritingScope = { key: string; noteId?: string };

export default function DraftWriting({
  scope,
  ...props
}: WritingProps & { scope: WritingScope }) {
  const role = useWorkspaceRole();
  const owner = useOwner();
  const available = !!owner && role !== "viewer";
  const manifest = useManifest(available);
  const plugins = manifest.data?.plugins;
  const ask = plugins?.find((plugin) => plugin.id === "ask");
  if (
    !available ||
    !supportsConversationalAsk(ask?.version, 3, scope.noteId ? 1 : 0) ||
    !libraryCommandAvailable(plugins, "ask", "ask") ||
    !ask?.contributes?.commands?.some(
      (command) => command.id === "clear-conversation",
    )
  ) {
    return null;
  }

  const generation = requestGeneration();
  return (
    <WritingTray
      key={JSON.stringify([
        scope.key,
        owner,
        generation,
        manifest.data?.plugins_rev,
      ])}
      {...props}
      previewStructure={
        !!manifest.data?.features?.includes("writing_structure_review")
      }
      generation={generation}
      noteId={scope.noteId}
    />
  );
}

const initial: Stage = { kind: "actions" };
function WritingTray({
  editor,
  body,
  enabled,
  onApply,
  anchor,
  generation,
  previewStructure,
  noteId,
}: WritingProps & {
  previewStructure: boolean;
  generation: number;
  noteId?: string;
}) {
  const [undo, setUndo] = useState<{ before: EditorSnapshot; after: string }>();
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  const [stage, setStage] = useState<Stage>(initial);
  const [selection, setSelection] = useState({
    start: body.length,
    end: body.length,
  });
  const snapshot = {
    text: body.replace(/\r\n?/g, "\n"),
    ...selection,
    direction: "none" as const,
  };
  const placement = useRef<EditorSnapshot | null>(null);
  const online = useBrowserOnline();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const prompt = useRef<HTMLInputElement>(null);
  const focusPrompt = useRef(false);
  const pending = useRef<AbortController | null>(null);
  const catalog = useQuery({
    queryKey: ["catalog"],
    queryFn: api.catalog,
    enabled: open && online,
  });
  const host = catalog.data?.plugins.find((plugin) => plugin.id === "ask")
    ?.ai_destinations?.chat?.host;

  useLayoutEffect(() => {
    const field = editor.current;
    if (!field) return;
    function rememberSelection() {
      if (!field) return;
      const { start, end } = readEditor(field);
      setSelection((old) =>
        old.start === start && old.end === end ? old : { start, end },
      );
    }
    rememberSelection();
    field.addEventListener("input", rememberSelection);
    field.addEventListener("select", rememberSelection);
    return () => {
      field.removeEventListener("input", rememberSelection);
      field.removeEventListener("select", rememberSelection);
    };
  }, [editor]);

  function restorePlacement(field: HTMLTextAreaElement, next: EditorSnapshot) {
    field.focus({ preventScroll: true });
    field.setSelectionRange(next.start, next.end, next.direction);
  }
  useLayoutEffect(() => {
    const next = placement.current;
    placement.current = null;
    if (next && editor.current?.value === next.text)
      restorePlacement(editor.current, next);
  }, [body, editor]);
  function apply(next: EditorSnapshot) {
    const field = editor.current;
    if (!field) return;
    if (field.value === next.text) restorePlacement(field, next);
    else placement.current = next;
    onApply(next.text, next.start);
  }

  useLayoutEffect(() => () => pending.current?.abort(), []);
  useLayoutEffect(() => {
    if (open && stage.kind === "prompt" && focusPrompt.current) {
      focusPrompt.current = false;
      prompt.current?.focus({ preventScroll: true });
    }
  }, [open, stage.kind]);
  useEffect(() => {
    if (!open) return;
    function dismiss(event: KeyboardEvent) {
      if (
        event.key !== "Escape" ||
        event.isComposing ||
        (event.target !== editor.current &&
          event.target !== trigger.current &&
          !panel.current?.contains(event.target as Node))
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      if (panel.current?.contains(document.activeElement))
        editor.current?.focus({ preventScroll: true });
      setOpen(false);
    }
    document.addEventListener("keydown", dismiss, true);
    return () => document.removeEventListener("keydown", dismiss, true);
  }, [editor, open]);

  function resume() {
    if (panel.current?.contains(document.activeElement))
      editor.current?.focus({ preventScroll: true });
  }
  function close() {
    resume();
    setOpen(false);
  }
  function reset() {
    pending.current?.abort();
    pending.current = null;
    close();
    setStage(initial);
  }
  async function generate(job: WritingJob) {
    if (
      !enabled ||
      !online ||
      pending.current ||
      generation !== requestGeneration()
    )
      return;
    const controller = new AbortController();
    pending.current = controller;
    close();
    setStage({ kind: "pending", job });
    try {
      const result = await api.command(
        "ask",
        "ask",
        {
          writing: {
            ...(previewStructure && { preview_structure: true }),
            action: job.action,
            draft: job.target.source,
            ...(noteId !== undefined && { note_id: noteId }),
            ...(job.instruction !== undefined && {
              instruction: job.instruction.trim(),
            }),
          },
        },
        controller.signal,
      );
      if (controller.signal.aborted || generation !== requestGeneration())
        return;
      const response = result as {
        type?: unknown;
        text?: unknown;
        structure_changed?: boolean;
      } | null;
      if (
        response?.type !== "markdown" ||
        typeof response.text !== "string" ||
        !response.text.trim()
      ) {
        setStage({ kind: "failed", job });
        return;
      }
      setCopied(false);
      setStage({
        kind: "ready",
        protected: response.structure_changed === true,
        target: job.target,
        text: response.text.replace(/\r\n?/g, "\n"),
      });
    } catch (error) {
      if (!controller.signal.aborted && generation === requestGeneration())
        setStage({
          kind: "failed",
          job,
          error: error instanceof ApiError ? error : undefined,
        });
    } finally {
      if (pending.current === controller) pending.current = null;
      if (!controller.signal.aborted && generation === requestGeneration())
        close();
    }
  }

  // A used-up allowance is sent as "too many requests", but trying again cannot help.
  const final =
    stage.kind === "failed" &&
    !!stage.error &&
    (!stage.error.retryable || stage.error.code === "ai_quota_exhausted");
  const status =
    stage.kind === "pending"
      ? t("writing.generating")
      : stage.kind === "ready"
        ? t("writing.ready")
        : stage.kind === "failed"
          ? t("writing.attention")
          : "";
  const replacement =
    stage.kind === "ready"
      ? writingReplacement(stage.target, snapshot.text)
      : null;
  const job =
    stage.kind === "prompt" || stage.kind === "failed" ? stage.job : null;
  function canSend(current: EditorSnapshot, job: WritingJob) {
    return (
      job.target.start === job.target.end ||
      writingReplacement(job.target, current.text) !== null
    );
  }
  const remaining =
    stage.kind === "prompt"
      ? (stage.job.action === "translate" ? 80 : 500) -
        Array.from(stage.job.instruction ?? "").length
      : 0;
  const caret = snapshot.start === snapshot.end;
  const sourceAvailable = !job || canSend(snapshot, job);
  function retry(job: WritingJob) {
    if (editor.current && canSend(readEditor(editor.current), job))
      void generate(job);
  }

  return (
    <>
      {createPortal(
        <button
          type="button"
          className={`button ${styles.trigger}`}
          ref={trigger}
          aria-label={t("writing.tools")}
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          title={t("writing.tools")}
          onMouseDown={(event) => event.preventDefault()}
          disabled={!enabled && !open}
          onClick={() => (open ? close() : setOpen(true))}
        >
          <WritingIcon name="writing" />
          {stage.kind === "pending" && <span className={styles.progress} />}
          {!open && (stage.kind === "ready" || stage.kind === "failed") && (
            <span
              className={`${styles.dot} ${stage.kind === "failed" ? styles.errorDot : ""}`}
            />
          )}
        </button>,
        anchor,
      )}
      <span className="sr-only" role="status">
        {status}
      </span>
      {open && (
        <section
          className={styles.tray}
          id={id}
          ref={panel}
          aria-label={t("writing.tools")}
          onMouseDown={(event) => {
            if ((event.target as Element).closest("button"))
              event.preventDefault();
          }}
        >
          {stage.kind === "actions" && undo && undo.after === snapshot.text && (
            <button
              type="button"
              className="button"
              onClick={() => {
                if (editor.current?.value === undo.after) {
                  apply(undo.before);
                  setUndo(undefined);
                  close();
                }
              }}
            >
              {t("settingsplugins.undo")}
            </button>
          )}
          {stage.kind === "actions" &&
            (online ? (
              <>
                <p>
                  {host
                    ? t("writing.disclosure_host", { host })
                    : t("writing.disclosure")}
                </p>
                {caret && (
                  <p className="muted">
                    {t("writing.help")} · {t("fmt.none")}
                  </p>
                )}
                {snapshot.text && (
                  <p className="muted">
                    {caret
                      ? t("fmt.rest") + " · " + t("fmt.draft")
                      : t("fmt.selection")}{" "}
                    · {t("fmt.chars")}:{" "}
                    {
                      Array.from(writingTarget(snapshot, "polish").source)
                        .length
                    }{" "}
                    / 2500
                  </p>
                )}
                <div className={styles.actions}>
                  {actions.map(({ id, icon, label }) => (
                    <button
                      key={id}
                      type="button"
                      className={`button ${styles.action}`}
                      aria-label={t(label)}
                      disabled={
                        !enabled ||
                        !acceptsWritingTarget(writingTarget(snapshot, id), id)
                      }
                      onClick={(event) => {
                        if (!editor.current) return;
                        const target = writingTarget(
                          readEditor(editor.current),
                          id,
                        );
                        if (!acceptsWritingTarget(target, id)) return;
                        if (id === "write" || id === "translate") {
                          focusPrompt.current =
                            event.currentTarget === document.activeElement;
                          setStage({
                            kind: "prompt",
                            job: { action: id, target, instruction: "" },
                          });
                        } else void generate({ action: id, target });
                      }}
                    >
                      {icon === "polish" || icon === "develop" ? (
                        <WritingIcon name={icon} />
                      ) : (
                        <Icon name={icon} />
                      )}
                      <span className={styles.actionLabel} aria-hidden="true">
                        {t(label)}
                      </span>
                    </button>
                  ))}
                </div>
                {writingSourceTooLong(writingTarget(snapshot, "polish")) && (
                  <>
                    <p>{t("writing.select_shorter")}</p>
                    <details>
                      <summary className="button">
                        {t("writing.sections")}
                      </summary>
                      {writingSections(snapshot.text).map((section) => (
                        <button
                          type="button"
                          key={section.start}
                          className="button"
                          onClick={() => {
                            if (
                              !editor.current ||
                              editor.current.value !== section.original
                            )
                              return;
                            restorePlacement(editor.current, {
                              ...section,
                              text: section.original,
                              direction: "forward",
                            });
                            setSelection({
                              start: section.start,
                              end: section.end,
                            });
                          }}
                        >
                          {Array.from(section.source).slice(0, 42).join("")} ·{" "}
                          {t("writing.length", {
                            count: Array.from(section.source).length,
                          })}
                        </button>
                      ))}
                    </details>
                  </>
                )}
              </>
            ) : (
              <p>{t("ask.offline")}</p>
            ))}
          {stage.kind === "prompt" && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (
                  remaining >= 0 &&
                  enabled &&
                  online &&
                  stage.job.instruction?.trim()
                )
                  retry(stage.job);
              }}
            >
              {stage.job.action === "write" && !stage.job.target.source && (
                <p className="muted">{t("fmt.none")}</p>
              )}
              <label className={styles.prompt}>
                {t(
                  stage.job.action === "translate"
                    ? "writing.language"
                    : "writing.brief",
                )}
                <input
                  ref={prompt}
                  className="field"
                  aria-invalid={remaining < 0 || undefined}
                  aria-describedby={id + "-remaining"}
                  value={stage.job.instruction}
                  onChange={(event) => {
                    const instruction = event.target.value;
                    setStage({
                      kind: "prompt",
                      job: { ...stage.job, instruction },
                    });
                  }}
                />
              </label>
              <small
                id={id + "-remaining"}
                className={remaining < 0 ? "error" : "muted"}
              >
                {t(remaining < 0 ? "fmt.excess" : "fmt.remaining")}:{" "}
                {Math.abs(remaining)}
              </small>
              {!sourceAvailable && <p>{t("writing.reselect")}</p>}
              <div className={styles.buttons}>
                <button
                  type="button"
                  className="button"
                  onClick={() => {
                    resume();
                    setStage(initial);
                  }}
                >
                  {t("slots.back")}
                </button>
                <button
                  type="submit"
                  className="button"
                  disabled={
                    !enabled ||
                    !online ||
                    !sourceAvailable ||
                    remaining < 0 ||
                    !stage.job.instruction?.trim()
                  }
                >
                  {t("writing.preview")}
                </button>
              </div>
            </form>
          )}
          {stage.kind === "pending" && (
            <div className={styles.buttons}>
              <p>{status}</p>
              <button type="button" className="button" onClick={reset}>
                {t("profilepanel.cancel")}
              </button>
            </div>
          )}
          {stage.kind === "ready" && (
            <>
              <div className={styles.preview}>{stage.text}</div>
              {stage.target.source && (
                <details>
                  <summary className="button">
                    {t("fmt.original")} · {t("fmt.chars")}:{" "}
                    {Array.from(stage.target.source).length} →{" "}
                    {Array.from(stage.text).length}
                  </summary>
                  <div className={styles.preview}>{stage.target.source}</div>
                </details>
              )}
              {stage.target.source && (
                <details>
                  <summary className="button">{t("writing.changes")}</summary>
                  <NoteDiff before={stage.target.source} after={stage.text} />
                </details>
              )}
              {stage.protected && <p role="alert">{t("writing.structure")}</p>}
              {!replacement && stage.target.start !== stage.target.end && (
                <p>{t("writing.source_changed")}</p>
              )}
              <div className={styles.buttons}>
                <button type="button" className="button" onClick={reset}>
                  {t("writing.discard")}
                </button>
                {stage.protected ? (
                  <button
                    type="button"
                    className="button"
                    onClick={() => void copyText(stage.text).then(setCopied)}
                  >
                    {t(copied ? "settingsaccess.copied" : "draft.copy")}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="button"
                    disabled={!enabled}
                    onClick={() => {
                      if (!editor.current || generation !== requestGeneration())
                        return;
                      const current = readEditor(editor.current);
                      const range = writingReplacement(
                        stage.target,
                        current.text,
                      );
                      if (!!range !== !!replacement) return;
                      const next = applyWritingSuggestion(
                        current,
                        stage.text,
                        range,
                      );
                      setUndo({ before: current, after: next.text });
                      apply(next);
                      reset();
                    }}
                  >
                    {t(replacement ? "writing.apply" : "writing.insert")}
                  </button>
                )}
              </div>
            </>
          )}
          {stage.kind === "failed" && (
            <>
              <p>
                {final || (sourceAvailable && stage.error)
                  ? stage.error?.message
                  : t(sourceAvailable ? "writing.failed" : "writing.reselect")}
              </p>
              <div className={styles.buttons}>
                <button
                  type="button"
                  className="button"
                  onClick={() => {
                    resume();
                    setStage(initial);
                  }}
                >
                  {t("slots.back")}
                </button>
                {!final && (
                  <button
                    type="button"
                    className="button"
                    disabled={!enabled || !online || !sourceAvailable}
                    onClick={() => retry(stage.job)}
                  >
                    {t("ask.retry")}
                  </button>
                )}
              </div>
            </>
          )}
        </section>
      )}
    </>
  );
}
