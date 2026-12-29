import { useEffect, useState } from "react";
// A workspace choice survives credential rotation. Never share between accounts.
export function localPreferenceKey(owner: string, feature: string) {
  let scope = owner;
  try {
    const parsed = JSON.parse(owner);
    if (Array.isArray(parsed) && parsed.length === 3)
      scope = JSON.stringify(parsed.slice(0, 2));
  } catch {
    /* Single-user owner ID */
  }
  return "spunto:" + feature + ":" + encodeURIComponent(scope);
}
type Pair = [string, string];
function readPairs(key: string): Pair[] {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (Array.isArray(stored))
      return stored.filter(
        (pair) =>
          Array.isArray(pair) &&
          pair.length === 2 &&
          pair.every((s) => typeof s === "string"),
      );
  } catch {
    /* Read-only browser */
  }
  return [];
}
export function useShortcuts(owner: string, feature: string) {
  const key = localPreferenceKey(owner, feature);
  const [items, setItems] = useState(() => readPairs(key));
  const [error, setError] = useState(false);
  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (event.key === key || event.key === null) setItems(readPairs(key));
    };
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, [key]);
  const commit = (next: Pair[]) => {
    try {
      localStorage.setItem(key, JSON.stringify(next));
      setItems(next);
      setError(false);
      return true;
    } catch {
      setError(true);
      return false;
    }
  };
  // Start from what is stored now: another tab may have saved since.
  const except = (name: string) =>
    readPairs(key).filter(([n]) => n !== name.trim());
  return {
    items,
    error,
    save: (name: string, value: string) =>
      commit([...except(name), [name.trim(), value]]),
    remove: (name: string) => commit(except(name)),
  };
}
