import { useState, type RefObject } from "react";
import { useOwner } from "../../lib/query";
import { useShortcuts } from "../../lib/localShortcuts";
import { t } from "../../lib/i18n";
import styles from "./DraftWriting.module.css";
type Props = {
  selection: string;
  close: () => void;
  body: string;
  editor: RefObject<HTMLTextAreaElement | null>;
  write: (body: string, start: number, end?: number) => void;
  epoch?: number;
};
export default function Templates(props: Props) {
  const owner = useOwner();
  return owner ? (
    <Patterns
      {...props}
      owner={owner}
      key={JSON.stringify([owner, props.epoch])}
    />
  ) : null;
}
function Patterns({
  owner,
  editor,
  write,
  body,
  selection,
  close,
}: Props & { owner: string }) {
  const { items, error, save, remove } = useShortcuts(owner, "templates");
  const [name, setName] = useState("");
  const [date, setDate] = useState(false);
  const [query, setQuery] = useState("");
  const [saved, setSaved] = useState(false);
  const [deleting, setDeleting] = useState<string>();
  const duplicate = items.find(([key]) => key === name.trim());
  const shown = items.filter(([key, value]) =>
    [key, value].some((text) =>
      text.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
    ),
  );
  const hasSelection = !!selection.trim();
  const [undo, setUndo] = useState<{
    before: string;
    after: string;
    start: number;
    end: number;
  }>();
  function expand(pattern: string) {
    const now = new Date();
    const day = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, "0"),
      String(now.getDate()).padStart(2, "0"),
    ].join("-");
    return date ? pattern.replaceAll("{{date}}", day) : pattern;
  }
  function insert(pattern: string) {
    const field = editor.current;
    if (!field) return;
    const { value: before, selectionStart: start, selectionEnd: end } = field;
    const text = expand(pattern);
    const after = before.slice(0, start) + text + before.slice(end);
    setUndo({ before, after, start, end });
    field.focus();
    write(after, start + text.length);
  }
  return (
    <section
      className={"stack card " + styles.templates}
      aria-label={t("template.title")}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          if (deleting) setDeleting(undefined);
          else close();
        }
      }}
    >
      <div className={styles.buttons}>
        <p>
          {t("template.title")} · {items.length}
        </p>
        <button className="button" type="button" onClick={close}>
          {t("app.close")}
        </button>
      </div>
      <p className="muted">{t("template.hint")}</p>
      <p role="status">
        {saved
          ? t("fmt.saved")
          : duplicate
            ? t("fmt.duplicate")
            : hasSelection
              ? t("fmt.selection") +
                " · " +
                t("fmt.chars") +
                ": " +
                Array.from(selection).length
              : t("template.select")}
      </p>
      <div className="row">
        <input
          className="field"
          placeholder={t("local.name")}
          maxLength={70}
          aria-label={t("local.name")}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setSaved(false);
          }}
        />
        <button
          className="button"
          type="button"
          disabled={
            !name.trim() || !hasSelection || duplicate?.[1] === selection
          }
          onClick={() => {
            const field = editor.current;
            const selection = field?.value.slice(
              field.selectionStart,
              field.selectionEnd,
            );
            if (selection?.trim() && save(name, selection)) {
              setName("");
              setSaved(true);
              setQuery("");
            }
          }}
        >
          {t(duplicate ? "fmt.replace" : "template.save")}
        </button>
      </div>

      {error && (
        <p role="alert">
          {t("note.device_storage_is_full_or_unavailable_keep_this")}
        </p>
      )}
      {items.length > 0 && (
        <input
          type="search"
          className="field"
          placeholder={t("fmt.find")}
          aria-label={t("fmt.find")}
          value={query}
          onChange={(e) => {
            setQuery(e.currentTarget.value);
            setDeleting(undefined);
          }}
        />
      )}
      {items.length > 0 && !shown.length && (
        <button type="button" className="button" onClick={() => setQuery("")}>
          {t("fmt.reset")}
        </button>
      )}
      {items.some(([, value]) => value.includes("{{date}}")) && (
        <label>
          <input
            type="checkbox"
            checked={date}
            onChange={(e) => setDate(e.target.checked)}
          />
          {t("template.date")} <code>{"{{date}}"}</code>
        </label>
      )}
      {shown.map(([name, value]) => (
        <div key={name}>
          <div className="row">
            <button
              type="button"
              className="button"
              onClick={() => insert(value)}
            >
              {t("writing.insert")} · {name}
            </button>
            {deleting === name ? (
              <>
                <button
                  type="button"
                  className="button"
                  onClick={() => setDeleting(undefined)}
                >
                  {t("profilepanel.cancel")}
                </button>
                <button
                  type="button"
                  className="button"
                  onClick={() => {
                    remove(name);
                    setDeleting(undefined);
                    setSaved(false);
                  }}
                >
                  {t("fmt.confirm")} · {name}
                </button>
              </>
            ) : (
              <button
                type="button"
                className="button"
                onClick={() => setDeleting(name)}
              >
                {t("settingsplugins.delete")}
                {name}
              </button>
            )}
          </div>
          <details>
            <summary className="button">
              {t("fmt.preview")} · {name}
            </summary>
            <div className={styles.preview}>{expand(value)}</div>
          </details>
        </div>
      ))}
      {undo && body === undo.after && (
        <button
          type="button"
          className="button"
          onClick={() => {
            if (editor.current?.value === undo.after) {
              editor.current.focus();
              write(undo.before, undo.start, undo.end);
              setUndo(undefined);
            }
          }}
        >
          {t("settingsplugins.undo")}
        </button>
      )}
    </section>
  );
}
