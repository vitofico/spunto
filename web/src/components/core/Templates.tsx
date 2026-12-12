import { useState, type RefObject } from "react";
import { useOwner } from "../../lib/query";
import { useShortcuts } from "../../lib/localShortcuts";
import { t } from "../../lib/i18n";
type Props = {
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
function Patterns({ owner, editor, write, body }: Props & { owner: string }) {
  const { items, error, save, remove } = useShortcuts(owner, "templates");
  const [name, setName] = useState("");
  const [date, setDate] = useState(false);
  const [empty, setEmpty] = useState(false);
  const [undo, setUndo] = useState<{
    before: string;
    after: string;
    start: number;
    end: number;
  }>();
  function insert(pattern: string) {
    const field = editor.current;
    if (!field) return;
    const { value: before, selectionStart: start, selectionEnd: end } = field;
    const now = new Date();
    const day = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, "0"),
      String(now.getDate()).padStart(2, "0"),
    ].join("-");
    const text = date ? pattern.replaceAll("{{date}}", day) : pattern;
    const after = before.slice(0, start) + text + before.slice(end);
    setUndo({ before, after, start, end });
    field.focus();
    write(after, start + text.length);
  }
  return (
    <section className="stack card" aria-label={t("template.title")}>
      <p className="muted">{t("template.hint")}</p>
      <div className="row">
        <input
          className="field"
          placeholder={t("local.name")}
          maxLength={70}
          aria-label={t("local.name")}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button
          className="button"
          type="button"
          disabled={!name.trim()}
          onClick={() => {
            const field = editor.current;
            const selection = field?.value.slice(
              field.selectionStart,
              field.selectionEnd,
            );
            setEmpty(!selection?.trim());
            if (selection?.trim() && save(name, selection)) setName("");
          }}
        >
          {t("template.save")}
        </button>
      </div>
      {empty && <p role="alert">{t("template.select")}</p>}
      {error && (
        <p role="alert">
          {t("note.device_storage_is_full_or_unavailable_keep_this")}
        </p>
      )}
      {items.length > 0 && (
        <label>
          <input
            type="checkbox"
            checked={date}
            onChange={(e) => setDate(e.target.checked)}
          />
          {t("template.date")} <code>{"{{date}}"}</code>
        </label>
      )}
      {items.map(([name, value]) => (
        <div key={name} className="row">
          <button
            type="button"
            className="button"
            onClick={() => insert(value)}
          >
            {t("writing.insert")} · {name}
          </button>
          <button type="button" className="button" onClick={() => remove(name)}>
            {t("settingsplugins.delete")}
            {name}
          </button>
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
