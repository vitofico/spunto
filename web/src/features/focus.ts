import { useCallback, useEffect, useRef } from "react";

/** Give focus a place after the pressed control went away, but never take it from where the user has moved since. */
export function recoverFocus(
  target: HTMLElement | null | undefined,
  area?: Element | null,
) {
  const active = document.activeElement;
  if (!active || active === document.body || area?.contains(active))
    target?.focus({ preventScroll: true });
}

/**
 * Removing a row takes the focused button with it. Mark the list with `data-rows` and each
 * row's button with `data-remove`, call `removing(button)` on press and give `fallback` to
 * what remains when the list is empty: focus then moves to the next row, or there.
 */
export function useRemovalFocus() {
  const place = useRef<HTMLElement>(null);
  const pressed = useRef<{
    button: HTMLElement;
    rows: Element | null;
    index: number;
  }>(undefined);
  const recover = useCallback(() => {
    const last = pressed.current;
    if (!last || last.button.isConnected) return;
    const left = last.rows?.isConnected
      ? last.rows.querySelectorAll<HTMLElement>("[data-remove]")
      : [];
    const next = left[Math.min(last.index, left.length - 1)] ?? place.current;
    // The other rows are still switched off until the change has settled.
    if (next?.matches(":disabled")) return;
    pressed.current = undefined;
    recoverFocus(next);
  }, []);
  useEffect(recover);
  useEffect(() => recover, [recover]);
  const removing = useCallback((button: HTMLElement) => {
    const rows = button.closest("[data-rows]");
    pressed.current = {
      button,
      rows,
      index: [...(rows?.querySelectorAll("[data-remove]") ?? [])].indexOf(
        button,
      ),
    };
  }, []);
  const fallback = useCallback((element: HTMLElement | null) => {
    place.current = element;
  }, []);
  return { removing, fallback };
}
