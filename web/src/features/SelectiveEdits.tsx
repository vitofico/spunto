import { useEffect, useMemo, useState } from "react";
import { bodyParts, assembleBody } from "../lib/selectiveEdits";
import { NoteDiff } from "../components/core/NoteDiff";
import { t } from "../lib/i18n";
export type AcceptedEdit = { body: string; version: number };
export function SelectiveEdits({
  before,
  after,
  version,
  onChange,
}: {
  before: string;
  after: string;
  version: number;
  /** Null when every change is unticked: there is nothing to apply. */
  onChange: (edit: AcceptedEdit | null) => void;
}) {
  const parts = useMemo(() => bodyParts(before, after), [before, after]);
  const [selection, setSelection] = useState(
    () =>
      new Set(
        parts.flatMap((part, index) => (part.kind === "change" ? [index] : [])),
      ),
  );
  const body = assembleBody(parts, selection);
  useEffect(() => {
    onChange(body === before ? null : { body, version });
    return () => onChange(null);
  }, [before, body, version, onChange]);
  return (
    <>
      <fieldset>
        <legend>{t("edits.choose")}</legend>
        {parts.map(
          (part, index) =>
            part.kind === "change" && (
              <div key={index}>
                <label>
                  <input
                    type="checkbox"
                    checked={selection.has(index)}
                    onChange={(event) =>
                      setSelection((selected) => {
                        const next = new Set(selected);
                        if (event.target.checked) next.add(index);
                        else next.delete(index);
                        return next;
                      })
                    }
                  />
                  {t("edits.change", {
                    number: parts
                      .slice(0, index + 1)
                      .filter((value) => value.kind === "change").length,
                  })}
                </label>
                <NoteDiff
                  before={part.before.join("\n")}
                  after={part.after.join("\n")}
                />
              </div>
            ),
        )}
      </fieldset>
      <h3>{t("edits.preview")}</h3>
      <NoteDiff before={before} after={body} />
    </>
  );
}
