import { useEffect, useRef, useState } from "react";
import { Dialog } from "./Dialog";
import { useRemovalFocus } from "./focus";
import styles from "./Library.module.css";
import { Link } from "wouter";
import { useOwner } from "../lib/query";
import { t } from "../lib/i18n";
import { fold } from "../lib/text";
import {
  maxPinnedSearches,
  readSavedSearches,
  searchAddress,
  searchStorageKey,
  type SavedSearch,
} from "../lib/savedSearches";
import { createIdempotencyKey } from "../lib/drafts";
export function SavedSearches({
  search,
  unsupported = false,
}: {
  search: string;
  unsupported?: boolean;
}) {
  const owner = useOwner();
  const nameInput = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [items, setItems] = useState<SavedSearch[]>([]);
  const [editing, setEditing] = useState<string>();
  const [removing, setRemoving] = useState<string>();
  const [filter, setFilter] = useState("");
  const remover = useRef<HTMLButtonElement>(null);
  const { removing: leaving, fallback } = useRemovalFocus();
  const removal = items.find((item) => item.id === removing);
  const rename = items.find((item) => item.id === editing);
  const duplicate = items.some(
    (item) =>
      item.id !== editing &&
      item.name.toLowerCase() === name.trim().toLowerCase(),
  );
  const pinnedFull =
    items.filter((item) => item.pinned).length >= maxPinnedSearches;
  const hasWords = !!new URLSearchParams(search).get("q")?.trim();
  const canSave =
    !!name.trim() &&
    !duplicate &&
    (editing
      ? !!rename && rename.name !== name.trim()
      : hasWords && !unsupported && items.length < 30);
  const [error, setError] = useState(false);
  useEffect(() => {
    const read = () => {
      try {
        setItems(owner ? readSavedSearches(localStorage, owner) : []);
      } catch {
        setError(true);
      }
    };
    read();
    window.addEventListener("storage", read);
    return () => window.removeEventListener("storage", read);
  }, [owner]);
  function save(next: SavedSearch[]) {
    if (!owner) return false;
    try {
      localStorage.setItem(searchStorageKey(owner), JSON.stringify(next));
      setItems(next);
      window.dispatchEvent(new Event("spunto:searches"));
      setError(false);
      return true;
    } catch {
      setError(true);
      return false;
    }
  }
  const filtered = [...items]
    .filter((item) =>
      [item.name, new URLSearchParams(item.query.slice(8)).get("q") || ""].some(
        (part) => fold(part).includes(fold(filter.trim())),
      ),
    )
    .sort((a, b) => Number(b.pinned) - Number(a.pinned));
  return (
    <details className="search-filter-disclosure">
      <summary className="button" ref={fallback}>
        {t("search.saved")}
      </summary>
      <p>
        {t("search.saved_help")} <small>{items.length} / 30</small>
      </p>
      {items.length >= 30 && !editing && (
        <p role="status">{t("library.quota")}</p>
      )}
      {unsupported && <p role="status">{t("search.unsupported")}</p>}
      {rename && (
        <p>
          {t("timeline.rename")} · {rename.name}
        </p>
      )}
      <form
        className={styles.saveForm}
        onSubmit={(event) => {
          event.preventDefault();
          if (!canSave) return;
          const next = editing
            ? items.map((item) =>
                item.id === editing ? { ...item, name: name.trim() } : item,
              )
            : [
                ...items,
                {
                  id: createIdempotencyKey(),
                  name: name.trim(),
                  query: searchAddress(search),
                  pinned: !pinnedFull,
                },
              ];
          if (save(next)) {
            setName("");
            setEditing(undefined);
            setFilter("");
          }
        }}
      >
        <input
          className="field"
          aria-label={t("search.saved_name")}
          placeholder={t("search.saved_name")}
          ref={nameInput}
          aria-invalid={duplicate || undefined}
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={80}
        />
        <button className="button" disabled={!canSave}>
          {t(editing ? "sharednotes.save" : "search.save_view")}
        </button>
        {editing && (
          <button
            className="button"
            type="button"
            onClick={() => {
              setEditing(undefined);
              setName("");
            }}
          >
            {t("profilepanel.cancel")}
          </button>
        )}
      </form>
      {name.length >= 60 && <small>{name.length} / 80</small>}
      {!!name.trim() && !editing && !hasWords && (
        <p role="status">{t("search.save_needs_words")}</p>
      )}
      {duplicate && (
        <p role="alert" className="error">
          {t("library.duplicate")}
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {t("search.save_failed")}
        </p>
      )}
      {(items.length > 4 || filter) && (
        <label>
          {t("library.filter")}
          <input
            type="search"
            className="field"
            autoComplete="off"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </label>
      )}
      {filter && (
        <small role="status">
          {filtered.length} / {items.length}
        </small>
      )}
      {pinnedFull && (
        <p role="status">
          {t("search.pin_full", { count: maxPinnedSearches })}
        </p>
      )}
      <ul className={styles.saved} data-rows>
        {filtered.map((item) => {
          const params = new URLSearchParams(item.query.slice(8));
          const preview = [
            params.get("q"),
            params.get("from") && t("search.from") + " " + params.get("from"),
            params.get("to") && t("search.to") + " " + params.get("to"),
            params.get("archived") === "1" && t("search.include_archive"),
            params.get("sort") === "recent" && t("search.newest_first"),
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <li key={item.id}>
              <Link href={item.query}>{item.name}</Link>{" "}
              <small className={styles.preview} title={preview}>
                {preview}
              </small>
              <div className={styles.actions}>
                <label>
                  <input
                    type="checkbox"
                    checked={item.pinned}
                    disabled={pinnedFull && !item.pinned}
                    onChange={(event) =>
                      save(
                        items.map((value) =>
                          value.id === item.id
                            ? { ...value, pinned: event.target.checked }
                            : value,
                        ),
                      )
                    }
                  />
                  {t("search.pin_view")}
                </label>{" "}
                <button
                  className="button"
                  aria-label={t("timeline.rename") + " · " + item.name}
                  onClick={() => {
                    setEditing(item.id);
                    setName(item.name);
                    nameInput.current?.focus();
                    requestAnimationFrame(() => nameInput.current?.select());
                  }}
                >
                  {t("timeline.rename")}
                </button>
                <button
                  className="button"
                  data-remove
                  aria-label={t("search.remove_view", { name: item.name })}
                  onClick={(event) => {
                    remover.current = event.currentTarget;
                    setRemoving(item.id);
                  }}
                >
                  {t("search.delete_view")}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {removal && (
        <Dialog
          title={t("library.remove")}
          opener={remover.current}
          onClose={() => setRemoving(undefined)}
          footer={
            <>
              <button onClick={() => setRemoving(undefined)}>
                {t("profilepanel.cancel")}
              </button>
              <button
                onClick={() => {
                  if (remover.current) leaving(remover.current);
                  if (
                    save(items.filter((item) => item.id !== removing)) &&
                    editing === removing
                  ) {
                    setName("");
                    setEditing(undefined);
                  }
                  setRemoving(undefined);
                }}
              >
                {t("search.delete_view")}
              </button>
            </>
          }
        >
          <p>{removal.name}</p>
        </Dialog>
      )}
    </details>
  );
}
