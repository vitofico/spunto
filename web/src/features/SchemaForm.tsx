import { t, useLanguage } from "../lib/i18n";
import { useEffect, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import type { Args, Json, Schema } from "../lib/types";
import { choiceLabel, humanize } from "./format";
import styles from "./Feature.module.css";
import { validSchema } from "./validSchema";
export { validSchema } from "./validSchema";
/** What is wrong with the values, and the setting to go back to when there is one. */
export function validateSettings(
  schema: Schema,
  values: Args,
): { field?: string; message: string } | null {
  if (!validSchema(schema))
    return { message: t("schemaform.this_settings_schema_is_unavailable") };
  const properties = schema.properties ?? {};
  if (Object.keys(values).some((key) => !Object.hasOwn(properties, key)))
    return { message: t("schemaform.unknown_setting") };
  for (const [field, prop] of Object.entries(properties)) {
    if (prop["x-secret"]) continue;
    const value = values[field];
    const issue = (key: string, limits = {}) => ({
      field,
      message: t(key, { value1: prop.title ?? humanize(field), ...limits }),
    });
    if (value === undefined) {
      if (schema.required?.includes(field))
        return issue("schemaform.value1_is_required");
      continue;
    }
    const type = prop.type;
    const valid =
      type === "string"
        ? typeof value === "string"
        : type === "boolean"
          ? typeof value === "boolean"
          : type === "array"
            ? Array.isArray(value) && value.every((x) => typeof x === "string")
            : typeof value === "number" &&
              Number.isFinite(value) &&
              (type !== "integer" || Number.isInteger(value));
    if (!valid || (prop.enum && !prop.enum.includes(value)))
      return issue("schemaform.value1_has_an_invalid_value");
    if (
      typeof value === "number" &&
      (value < (prop.minimum ?? -Infinity) ||
        value > (prop.maximum ?? Infinity))
    )
      return issue("schemaform.value1_is_outside_its_range");
    if (typeof value === "string") {
      const length = [...value].length;
      const minimum = prop.minLength ?? 0;
      const maximum = prop.maxLength ?? 100000;
      if (length < minimum)
        return issue("schemaform.value1_is_too_short", { minimum });
      if (length > maximum)
        return issue("schemaform.value1_is_too_long", { maximum });
    }
    if (
      typeof value === "string" &&
      (prop as Record<string, unknown>).format === "time" &&
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)
    )
      return issue("schemaform.value1_must_be_a_time");
  }
  return null;
}
/** Characters left, once a text comes near its limit or passes it. */
function remainingLength(prop: Schema, value: Json) {
  if (prop.type !== "string" || typeof value !== "string" || !prop.maxLength)
    return null;
  const remaining = prop.maxLength - [...value].length;
  return remaining <= prop.maxLength / 5 ? remaining : null;
}
function withEntry(value: string[], entry: string) {
  const text = entry.trim();
  return text && !value.includes(text) ? [...value, text] : value;
}
function StringList({
  value,
  onChange,
  label,
  disabled,
  labels = false,
  entry,
  onEntry,
  ...field
}: {
  id: string;
  "aria-describedby"?: string;
  "aria-invalid"?: true;
  value: string[];
  onChange: (value: string[]) => void;
  /** Text typed but not added yet; the form adds it when it is submitted. */
  entry: string;
  onEntry: (entry: string) => void;
  label: string;
  disabled: boolean;
  labels?: boolean;
}) {
  useLanguage();
  const options = useQuery({
    queryKey: ["labels"],
    queryFn: api.labels,
    enabled: labels,
  });
  const listId = useId();
  const add = () => {
    const next = withEntry(value, entry);
    if (next !== value) onChange(next);
    onEntry("");
  };
  return (
    <div>
      <div className={styles.chips}>
        {value.map((text, i) => (
          <span className={styles.chip} key={`${text}-${i}`}>
            {text}{" "}
            <button
              type="button"
              aria-label={t("schemaform.remove_value1", { value1: text })}
              disabled={disabled}
              onClick={() => onChange(value.filter((_, index) => index !== i))}
            >
              ×
            </button>
          </span>
        ))}
      </div>
      {labels && (
        <datalist id={listId}>
          {options.data?.labels.map((item) => (
            <option key={item.path} value={item.path} />
          ))}
        </datalist>
      )}
      <div className={styles.row}>
        <input
          {...field}
          className="field"
          aria-label={t("schemaform.add_value1", { value1: label })}
          list={labels ? listId : undefined}
          value={entry}
          disabled={disabled}
          onChange={(e) => onEntry(e.target.value)}
          onKeyDown={(e) => {
            // The Enter that ends a composition picks a word, not the whole entry.
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
        />
        <button
          type="button"
          disabled={disabled || !entry.trim()}
          onClick={add}
        >
          {t("schemaform.add")}
        </button>
      </div>
    </div>
  );
}
/** What the form shows for a setting before anyone edits it. */
function startingValues(schema: Schema, initial: Args) {
  return Object.fromEntries(
    Object.entries(schema.properties ?? {})
      .filter(([, prop]) => !prop["x-secret"])
      .map(([key, prop]) => [
        key,
        initial[key] ??
          prop.default ??
          (prop.type === "boolean"
            ? false
            : prop.type === "array"
              ? []
              : prop.type === "number" || prop.type === "integer"
                ? (prop.minimum ?? 0)
                : ""),
      ]),
  ) as Args;
}
/** A setting can sit in a closed section: open it, or there is nothing to focus. */
function focusField(id: string) {
  const field = document.getElementById(id);
  for (
    let section = field?.closest("details");
    section;
    section = section.parentElement?.closest("details")
  )
    section.open = true;
  field?.focus();
}
export function SchemaForm({
  schema,
  initial = {},
  pluginId = "",
  secrets = {},
  onSave,
  onEdit,
  disabled = false,
  busy = false,
  submitLabel = t("schemaform.save_settings"),
  hiddenFields = [],
  advancedField,
  optionLabel,
  optionalDetails,
  submitDisabled = false,
  submitOnChange = false,
  readOnly = false,
}: {
  schema: Schema;
  initial?: Args;
  pluginId?: string;
  secrets?: Record<string, { set: boolean; source: string }>;
  onSave: (values: Args) => void;
  onEdit?: () => void;
  disabled?: boolean;
  busy?: boolean;
  submitLabel?: string;
  hiddenFields?: string[];
  advancedField?: string;
  optionLabel?: (key: string, value: Json) => string | undefined;
  optionalDetails?: { label: string; fields: readonly string[] };
  submitDisabled?: boolean;
  submitOnChange?: boolean;
  /** Shows the values to someone who may not change them. */
  readOnly?: boolean;
}) {
  useLanguage();
  const id = useId();
  const [values, setValues] = useState(() => startingValues(schema, initial));
  const [entries, setEntries] = useState<Record<string, string>>({});
  const [error, setError] = useState<ReturnType<typeof validateSettings>>(null);
  const locked = disabled || busy || readOnly;
  // Values saved here or on another device arrive while the form is open: they replace
  // what it shows, unless someone is editing it.
  const source = JSON.stringify(initial);
  const [baseline, setBaseline] = useState({ source, values });
  if (source !== baseline.source) {
    const next = startingValues(schema, initial);
    setBaseline({ source, values: next });
    if (
      JSON.stringify(values) === JSON.stringify(baseline.values) &&
      !Object.values(entries).some((entry) => entry.trim())
    )
      setValues(next);
  }
  // The button is disabled while saving, which drops the focus it had.
  const submit = useRef<HTMLButtonElement>(null);
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy && document.activeElement === document.body)
      submit.current?.focus({ preventScroll: true });
    wasBusy.current = busy;
  }, [busy]);
  if (!validSchema(schema))
    return (
      <p className="error" role="alert">
        {t("schemaform.this_settings_schema_is_unavailable")}
      </p>
    );
  const properties = Object.entries(schema.properties ?? {});
  const unchanged =
    submitOnChange &&
    !Object.values(entries).some((entry) => entry.trim()) &&
    !properties.some(
      ([key, prop]) =>
        !hiddenFields.includes(key) && values[key] !== prop.default,
    );
  const optional = (key: string) =>
    optionalDetails?.fields.includes(key) &&
    !schema.required?.includes(key) &&
    !hiddenFields.includes(key);
  const renderFields = (rows: [string, Schema][]) => (
    <>
      {rows.map(([key, prop]) => {
        if (hiddenFields.includes(key)) return null;
        const quietMode =
          key === "change_mode" &&
          [
            "label-suggestions",
            "title-summary",
            "voice-memos",
            "link-enrichment",
          ].includes(pluginId);
        const label = quietMode
          ? t("quiet.behavior")
          : (prop.title ?? humanize(key));
        const fieldId = `${id}-${key}`;
        const value = values[key];
        const extra = prop as Record<string, unknown>;
        const edited = () => {
          onEdit?.();
          setError((prior) => (prior?.field === key ? null : prior));
        };
        const update = (next: Json) => {
          edited();
          setValues((prior) => ({ ...prior, [key]: next }));
        };
        if (prop["x-secret"])
          return (
            <div className={styles.formField} key={key}>
              <span>{label}</span>
              <span className={styles.secret}>
                {t("schemaform.set_in_the_environment")}
                {secrets[key]?.set
                  ? t("schemaform.set")
                  : t("schemaform.not_set")}
                <br />
                <code>
                  SPUNTO_PLUGIN_{pluginId.replaceAll("-", "_").toUpperCase()}_
                  {key.toUpperCase()}
                </code>
              </span>
              {prop.description && <small>{prop.description}</small>}
            </div>
          );
        const segments = !!prop.enum && prop.enum.length <= 3;
        const onDevice = extra["x-scope"] === "device";
        const remaining = remainingLength(prop, value);
        const invalid = error?.field === key;
        const control = {
          id: fieldId,
          "aria-invalid":
            invalid || (remaining !== null && remaining < 0)
              ? (true as const)
              : undefined,
          "aria-describedby":
            [
              quietMode && `${fieldId}-behavior`,
              remaining !== null && `${fieldId}-remaining`,
              onDevice && `${fieldId}-device`,
              prop.description && `${fieldId}-help`,
              invalid && `${id}-error`,
            ]
              .filter(Boolean)
              .join(" ") || undefined,
        };
        const field = (
          <div className={styles.formField} key={key}>
            {segments ? (
              <span id={`${fieldId}-label`}>{label}</span>
            ) : (
              <label htmlFor={fieldId}>{label}</label>
            )}
            {quietMode && (
              <small id={`${fieldId}-behavior`}>
                {t(`quiet.behavior.${pluginId}`)}
              </small>
            )}
            {prop.enum ? (
              segments ? (
                <div
                  id={fieldId}
                  className={styles.segments}
                  role="group"
                  tabIndex={-1}
                  aria-labelledby={`${fieldId}-label`}
                  aria-describedby={control["aria-describedby"]}
                >
                  {prop.enum.map((choice, i) => (
                    <button
                      type="button"
                      key={i}
                      disabled={locked}
                      aria-pressed={value === choice}
                      onClick={() => update(choice)}
                    >
                      {quietMode &&
                      (choice === "ask_first" || choice === "automatic")
                        ? t(`quiet.mode.${choice}`)
                        : (optionLabel?.(key, choice) ?? choiceLabel(choice))}
                    </button>
                  ))}
                </div>
              ) : (
                <select
                  {...control}
                  className="field"
                  value={prop.enum.findIndex((x) => x === value)}
                  disabled={locked}
                  onChange={(e) => update(prop.enum![Number(e.target.value)])}
                >
                  {prop.enum.map((choice, i) => (
                    <option key={i} value={i}>
                      {quietMode &&
                      (choice === "ask_first" || choice === "automatic")
                        ? t(`quiet.mode.${choice}`)
                        : (optionLabel?.(key, choice) ?? choiceLabel(choice))}
                    </option>
                  ))}
                </select>
              )
            ) : prop.type === "boolean" ? (
              <input
                {...control}
                type="checkbox"
                className={styles.switch}
                role="switch"
                checked={value === true}
                disabled={locked}
                onChange={(e) => update(e.target.checked)}
              />
            ) : prop.type === "array" ? (
              <StringList
                {...control}
                label={label}
                entry={entries[key] ?? ""}
                onEntry={(entry) => {
                  edited();
                  setEntries((prior) => ({ ...prior, [key]: entry }));
                }}
                labels={
                  (prop.items as Record<string, unknown>)?.format === "label" ||
                  extra.format === "label"
                }
                value={
                  Array.isArray(value)
                    ? value.filter((x): x is string => typeof x === "string")
                    : []
                }
                onChange={update}
                disabled={locked}
              />
            ) : prop.type === "string" &&
              (prop.maxLength ?? 0) > 280 &&
              !prop.format ? (
              <textarea
                {...control}
                className="field"
                value={typeof value === "string" ? value : ""}
                rows={4}
                required={schema.required?.includes(key)}
                disabled={locked}
                onChange={(e) => update(e.target.value)}
              />
            ) : (
              <input
                {...control}
                className="field"
                type={
                  extra.format === "time" || extra.format === "date"
                    ? extra.format
                    : prop.type === "number" || prop.type === "integer"
                      ? "number"
                      : "text"
                }
                value={
                  typeof value === "string" || typeof value === "number"
                    ? value
                    : ""
                }
                step={prop.type === "integer" ? 1 : "any"}
                min={prop.minimum}
                max={prop.maximum}
                required={schema.required?.includes(key)}
                disabled={locked}
                onChange={(e) =>
                  update(
                    prop.type === "number" || prop.type === "integer"
                      ? e.target.valueAsNumber
                      : e.target.value,
                  )
                }
              />
            )}
            {remaining !== null && (
              <small
                id={`${fieldId}-remaining`}
                className={remaining < 0 ? "error" : undefined}
              >
                {t(remaining < 0 ? "fmt.excess" : "fmt.remaining")}:{" "}
                {Math.abs(remaining)}
              </small>
            )}
            {onDevice && (
              <small id={`${fieldId}-device`}>
                {t("schemaform.this_browser_only")}
              </small>
            )}
            {prop.description && (
              <small id={`${fieldId}-help`}>{prop.description}</small>
            )}
          </div>
        );
        return key === advancedField ? (
          <details className={styles.arrange} key={key}>
            <summary>{t("quiet.advanced")}</summary>
            {field}
          </details>
        ) : (
          field
        );
      })}
    </>
  );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (disabled || busy || submitDisabled || unchanged) return;
        const complete = { ...values };
        for (const [key, entry] of Object.entries(entries))
          complete[key] = withEntry(values[key] as string[], entry);
        setValues(complete);
        setEntries({});
        const issue = validateSettings(schema, complete);
        setError(issue);
        if (!issue) onSave(complete);
        else if (issue.field) focusField(`${id}-${issue.field}`);
      }}
    >
      {renderFields(properties.filter(([key]) => !optional(key)))}
      {optionalDetails && properties.some(([key]) => optional(key)) && (
        <details className={styles.formDetails}>
          <summary>{optionalDetails.label}</summary>
          {renderFields(properties.filter(([key]) => optional(key)))}
        </details>
      )}
      {error && (
        <p className="error" role="alert" id={`${id}-error`}>
          {error.message}
        </p>
      )}
      {!readOnly && properties.some(([, prop]) => !prop["x-secret"]) && (
        <button
          ref={submit}
          className="primary"
          disabled={disabled || busy || submitDisabled || unchanged}
        >
          {busy ? t("app.saving") : submitLabel}
        </button>
      )}
    </form>
  );
}
