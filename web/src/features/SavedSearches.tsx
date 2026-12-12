import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useOwner } from "../lib/query";
import { t } from "../lib/i18n";
import {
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
  const [name, setName] = useState("");
  const [items, setItems] = useState<SavedSearch[]>([]);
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
    if (!owner) return;
    try {
      localStorage.setItem(searchStorageKey(owner), JSON.stringify(next));
      setItems(next);
      window.dispatchEvent(new Event("spunto:searches"));
      setError(false);
    } catch {
      setError(true);
    }
  }
  return (
    <details className="search-filter-disclosure">
      <summary className="button">{t("search.saved")}</summary>
      <p>{t("search.saved_help")}</p>
      {unsupported && <p role="status">{t("search.unsupported")}</p>}
      <form
        className="row"
        onSubmit={(event) => {
          event.preventDefault();
          if (!unsupported && name.trim() && items.length < 30) {
            save([
              ...items,
              {
                id: createIdempotencyKey(),
                name: name.trim(),
                query: searchAddress(search),
                pinned: true,
              },
            ]);
            setName("");
          }
        }}
      >
        <input
          className="field"
          aria-label={t("search.saved_name")}
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={80}
        />
        <button
          className="button"
          disabled={unsupported || !name.trim() || items.length >= 30}
        >
          {t("search.save_view")}
        </button>
      </form>
      {error && (
        <p className="error" role="alert">
          {t("search.save_failed")}
        </p>
      )}
      <ul>
        {[...items]
          .sort((a, b) => Number(b.pinned) - Number(a.pinned))
          .map((item) => (
            <li key={item.id}>
              <Link href={item.query}>{item.name}</Link>{" "}
              <label>
                <input
                  type="checkbox"
                  checked={item.pinned}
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
                aria-label={t("search.remove_view", { name: item.name })}
                onClick={() =>
                  save(items.filter((value) => value.id !== item.id))
                }
              >
                {t("search.delete_view")}
              </button>
            </li>
          ))}
      </ul>
    </details>
  );
}
