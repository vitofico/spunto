import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import type { components } from "../lib/api-types";
import { useConfirm } from "../components/core/ConfirmDialog";
import { ApiError } from "../lib/errors";
import { requestGeneration } from "../lib/identity";
import { useBrowserOnline, useWorkspaceRole } from "../lib/query";
import { t, useLanguage } from "../lib/i18n";
import type { Meta } from "../lib/types";
import { Dialog } from "./Dialog";
import styles from "./ImageGeneration.module.css";

const endpoint = "/api/v1/ai/images";
type ImageChoice = components["schemas"]["ImageChoice"];
type Choice = Omit<ImageChoice, "revision">;
type Model = ImageChoice & {
  destination: string;
  leaves_network: boolean;
};
type Catalog = { models: Model[]; default: Choice | null; can_manage: boolean };
type Insert = (
  file: File,
  signal: AbortSignal,
  format: (snippet: string) => string,
) => Promise<unknown>;
type Props = { opener: HTMLElement | null; onClose: () => void } & (
  | { insert: Insert; onSaved?: never }
  | { insert?: never; onSaved: (choice: Choice) => void }
);
const same = (model: Model, choice: Choice | null) =>
  model.profile === choice?.profile && model.model === choice.model;
const modelName = (choice: Choice) => choice.profile + " · " + choice.model;

export function ImageSettings() {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<Choice>();
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <section className={styles.form}>
      <h2>{t("images.settings")}</h2>
      <p>{t("images.settings_hint")}</p>
      <button
        className="button"
        ref={trigger}
        aria-haspopup="dialog"
        type="button"
        onClick={() => setOpen(true)}
      >
        {t("images.choose")}
      </button>
      {saved && (
        <p role="status">
          {t("images.saved")} {modelName(saved)}
        </p>
      )}
      {open && (
        <ImageGeneration
          opener={trigger.current}
          onClose={() => setOpen(false)}
          onSaved={setSaved}
        />
      )}
    </section>
  );
}

// Use only the server-generated attachment URL. Alt text and captions stay local
// until the ordinary draft is saved and must remain literal Markdown text.
function literal(value: string) {
  return value
    .trim()
    .replace(/[\r\n]+/g, " ")
    .replace(/([\\[\]<>*_~`#!|])/g, "\\$1");
}
export function imageMarkdown(snippet: string, alt: string, caption: string) {
  const suffix = snippet.lastIndexOf("](/a/");
  if (!snippet.startsWith("![") || suffix < 2 || !snippet.endsWith(")"))
    throw new Error();
  return (
    "![" +
    literal(alt) +
    snippet.slice(suffix) +
    (caption.trim() ? "\n\n" + literal(caption) : "")
  );
}

function errorKey(error: unknown) {
  if (error instanceof ApiError) {
    if (error.code === "ai_image_changed") return "images.changed";
    if (error.code === "ai_image_invalid") return "images.invalid";
    if (error.code === "ai_image_rejected") return "images.rejected";
    if (error.code === "ai_quota_exhausted") return "images.quota";
    if (error.code === "ai_image_timeout") return "images.timeout";
    if (error.code === "ai_image_unavailable") return "images.unavailable";
    if (error.status === 403) return "errors.this_action_is_not_permitted";
    if (error.status === 0) return "images.unreachable";
    if (error.status === 429) return "errors.wait_a_little_before_trying_again";
    if (error.status >= 500)
      return "errors.the_server_could_not_complete_this_action_try";
  }
  return "images.unavailable";
}

export default function ImageGeneration({
  opener,
  onClose,
  insert,
  onSaved,
}: Props) {
  useLanguage();
  const client = useQueryClient();
  const online = useBrowserOnline();
  const role = useWorkspaceRole();
  const allowed = insert ? role !== "viewer" : role === "owner";
  const [generation] = useState(requestGeneration);
  const [catalog, setCatalog] = useState<Catalog>();
  const [index, setIndex] = useState(0);
  const [prompt, setPrompt] = useState("");
  const [alt, setAlt] = useState("");
  const [caption, setCaption] = useState("");
  const [error, setError] = useState<string | ApiError>();
  const [pending, setPending] = useState<
    "catalog" | "create" | "save" | "upload"
  >();
  const [preview, setPreview] = useState<{ file: File; url: string }>();
  const [decoded, setDecoded] = useState(false);
  const [confirm, confirmation] = useConfirm();
  const active = useRef<AbortController | null>(null);
  const objectURL = useRef<string | null>(null);
  const help = useId();
  const current = () => generation === requestGeneration();
  const selected = catalog?.models[index];
  const trimmed = prompt.trim();
  const excess = Array.from(trimmed).length - 4000;
  const tooLong = excess > 0;
  const cancel = useCallback(() => {
    active.current?.abort();
    active.current = null;
    if (objectURL.current) URL.revokeObjectURL(objectURL.current);
    objectURL.current = null;
  }, []);
  useLayoutEffect(() => cancel, [cancel]);
  function close() {
    cancel();
    onClose();
  }
  /** Escape or a click outside: easy to do by accident, and an image costs a provider call. */
  async function leave() {
    if (
      insert &&
      (preview || pending === "create") &&
      !(await confirm({
        title: t("images.discard_title"),
        body: t("images.discard_body"),
        confirmLabel: t("images.discard"),
        danger: true,
      }))
    )
      return;
    close();
  }

  const load = useCallback(
    async (changed = false) => {
      if (!allowed || active.current || generation !== requestGeneration())
        return;
      if (!navigator.onLine) {
        setError("images.offline");
        return;
      }
      const controller = new AbortController();
      active.current = controller;
      setCatalog(undefined);
      setPending("catalog");
      setError(changed ? "images.changed" : undefined);
      try {
        const data = await api.request<Catalog>(endpoint, {
          signal: controller.signal,
        });
        if (controller.signal.aborted || generation !== requestGeneration())
          return;
        if (!insert && !data.can_manage) {
          setError("images.manage");
          return;
        }
        if (
          !Array.isArray(data.models) ||
          !data.models.length ||
          data.models.some(
            (m) =>
              !m.profile ||
              !m.model ||
              !m.destination ||
              !m.revision ||
              typeof m.leaves_network !== "boolean",
          )
        ) {
          setError("images.unavailable");
          return;
        }
        setIndex(
          Math.max(
            0,
            data.models.findIndex((item) => same(item, data.default)),
          ),
        );
        setCatalog(data);
      } catch (error) {
        if (!controller.signal.aborted) setError(errorKey(error));
      } finally {
        if (active.current === controller) {
          active.current = null;
          setPending(undefined);
        }
      }
    },
    [allowed, generation, !!insert],
  );
  // One discovery per explicit opening. No focus, reconnect or mutation retries.
  useEffect(() => {
    let live = true;
    queueMicrotask(() => {
      if (live) void load();
    });
    return () => {
      live = false;
    };
  }, [load]);

  async function submit() {
    if (
      !allowed ||
      !navigator.onLine ||
      !selected ||
      active.current ||
      !current() ||
      (insert && (!trimmed || tooLong))
    )
      return;
    const { profile, model, revision } = selected;
    const choice: ImageChoice = { profile, model, revision };
    const controller = new AbortController();
    active.current = controller;
    const signal = controller.signal;
    let changed = false;
    setPending(insert ? "create" : "save");
    setError(undefined);
    const timer = window.setTimeout(
      () => {
        if (active.current !== controller) return;
        controller.abort();
        active.current = null;
        setPending(undefined);
        setError(insert ? "images.timeout" : "images.unavailable");
      },
      insert ? 310_000 : 30_000,
    );
    try {
      if (!insert) {
        const result = await api.request<Choice>(endpoint, {
          method: "PUT",
          body: choice,
          signal,
        });
        if (signal.aborted || !current()) return;
        onSaved(result);
        close();
        return;
      }
      const blob = await api.request<Blob>(endpoint, {
        method: "POST",
        body: {
          ...choice,
          prompt: trimmed,
        } satisfies components["schemas"]["GenerateImage"],
        responseType: "blob",
        signal,
      });
      if (signal.aborted || !current()) return;
      const limit = client.getQueryData<Meta>(["meta"])?.max_upload_bytes;
      const type = blob.type;
      if (
        !["image/png", "image/jpeg", "image/webp"].includes(type) ||
        blob.size === 0 ||
        blob.size > Math.min(limit ?? 10_000_000, 10_000_000)
      ) {
        setError("images.invalid");
        return;
      }
      const file = new File([blob], "generated." + type.slice(6), { type });
      const url = URL.createObjectURL(file);
      objectURL.current = url;
      setDecoded(false);
      setPreview({ file, url });
    } catch (error) {
      if (!signal.aborted && current()) {
        const key = errorKey(error);
        setError(key);
        changed = key === "images.changed";
      }
    } finally {
      window.clearTimeout(timer);
      if (active.current === controller) {
        active.current = null;
        setPending(undefined);
        if (changed) void load(true);
      }
    }
  }

  async function attach() {
    if (
      !insert ||
      !preview ||
      !decoded ||
      !allowed ||
      !navigator.onLine ||
      !current() ||
      active.current
    )
      return;
    const controller = new AbortController();
    active.current = controller;
    setPending("upload");
    setError(undefined);
    try {
      await insert(preview.file, controller.signal, (snippet) => {
        if (!current()) throw new ApiError(409, "identity_changed");
        return imageMarkdown(snippet, alt, caption);
      });
      if (!controller.signal.aborted) close();
    } catch (error) {
      if (!controller.signal.aborted)
        setError(
          !(error instanceof ApiError)
            ? "editor.could_not_attach_the_image_try_again"
            : error.status
              ? error
              : "images.unreachable",
        );
    } finally {
      if (active.current === controller) {
        active.current = null;
        setPending(undefined);
      }
    }
  }
  const problem = !online ? "images.offline" : error;
  return (
    <Dialog
      opener={opener}
      title={insert ? t("images.title") : t("images.settings")}
      onClose={() => void leave()}
      footer={
        <>
          <button type="button" onClick={close}>
            {preview ? t("images.discard") : t("images.cancel")}
          </button>
          {preview ? (
            <button
              className="primary"
              type="button"
              disabled={!decoded || !online || !!pending || !allowed}
              onClick={() => void attach()}
            >
              {t("images.insert")}
            </button>
          ) : selected ? (
            <button
              className="primary"
              type="button"
              disabled={
                !online ||
                !!pending ||
                !allowed ||
                (!!insert && (!trimmed || tooLong))
              }
              onClick={() => void submit()}
            >
              {insert ? t("images.create") : t("images.save")}
            </button>
          ) : (
            online &&
            !pending &&
            allowed &&
            problem !== "images.manage" && (
              <button
                className="button"
                type="button"
                onClick={() => void load()}
              >
                {t("images.retry")}
              </button>
            )
          )}
        </>
      }
    >
      <div className={styles.form}>
        {preview ? (
          <>
            <img
              className={styles.preview}
              alt={t("images.preview")}
              src={preview.url}
              onLoad={() => setDecoded(true)}
              onError={() => {
                URL.revokeObjectURL(preview.url);
                objectURL.current = null;
                setPreview(undefined);
                setError("images.invalid");
              }}
            />
            {caption.trim() && <p className="muted">{caption.trim()}</p>}
            {selected && (
              <details>
                <summary className="button">
                  {t("images.prompt")} · {modelName(selected)}
                </summary>
                <p>{trimmed}</p>
              </details>
            )}
            <p className="muted">{t("images.preview_hint")}</p>
            <label>
              {t("images.alt")}
              <input
                className="field"
                disabled={!!pending}
                value={alt}
                onChange={(event) => setAlt(event.target.value)}
                aria-describedby={help}
              />
            </label>
            <small id={help}>{t("images.alt_help")}</small>
            <label>
              {t("images.caption")}
              <input
                className="field"
                disabled={!!pending}
                value={caption}
                onChange={(event) => setCaption(event.target.value)}
              />
            </label>
            <button
              type="button"
              disabled={!!pending}
              className="button"
              onClick={() => {
                cancel();
                setPreview(undefined);
                setError(undefined);
                setDecoded(false);
              }}
            >
              {t("fmt.editPrompt")}
            </button>
          </>
        ) : (
          <>
            {selected && catalog && (
              <>
                <label>
                  {t("images.model")}
                  <select
                    className="field"
                    disabled={!!pending}
                    value={index}
                    onChange={(event) => {
                      setIndex(Number(event.target.value));
                      setError(undefined);
                    }}
                  >
                    {catalog.models.map((item, n) => (
                      <option key={n} value={n}>
                        {modelName(item)}
                        {same(item, catalog.default)
                          ? " · " + t("images.default")
                          : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <div className={styles.disclosure}>
                  <p>
                    {t("images.destination", { name: selected.destination })}
                  </p>
                  {selected.leaves_network && <p>{t("images.external")}</p>}
                  {insert && <p>{t("images.only_prompt")}</p>}
                </div>
              </>
            )}
            {insert && (selected || prompt) && (
              <label>
                {t("images.prompt")}
                <textarea
                  className="field"
                  rows={4}
                  placeholder={t("images.example")}
                  value={prompt}
                  onChange={(event) => setPrompt(event.target.value)}
                  disabled={!!pending}
                  aria-invalid={tooLong || undefined}
                />
              </label>
            )}
            {insert && selected && !prompt && (
              <button
                type="button"
                className="button"
                disabled={!!pending}
                onClick={() => setPrompt(t("images.example"))}
              >
                {t("fmt.example")}
              </button>
            )}
            {tooLong && (
              <p className="error" role="alert">
                {t("images.limit", { count: 4000 })} {t("fmt.excess")}: {excess}
              </p>
            )}
          </>
        )}
        {pending && (
          <p role="status">
            {pending === "catalog"
              ? t("images.loading")
              : pending === "create"
                ? t("images.creating")
                : pending === "upload"
                  ? t("images.inserting")
                  : t("app.saving")}
          </p>
        )}
        {problem && (
          <p role="alert" className="error">
            {problem instanceof ApiError ? problem.message : t(problem)}
          </p>
        )}
      </div>
      {confirmation}
    </Dialog>
  );
}
