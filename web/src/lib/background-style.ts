export type BackgroundStyle = "plain" | "woodgrain" | "engraved-edge";
export const backgroundStyleKey = "spunto:background-style";
export function readBackgroundStyle(): BackgroundStyle {
  try {
    const stored = localStorage.getItem(backgroundStyleKey);
    if (stored === "plain") return stored;
    if (stored === "engraved-edge" || stored === "cut-letter")
      return "engraved-edge";
  } catch {
    // The original artwork also applies when device storage is unavailable.
  }
  return "woodgrain";
}
export function applyBackgroundStyle(style: BackgroundStyle) {
  document.documentElement.dataset.background = style;
}
export function saveBackgroundStyle(style: BackgroundStyle) {
  try {
    localStorage.setItem(backgroundStyleKey, style);
  } catch {
    // The current choice still works when browser storage is unavailable.
  }
  applyBackgroundStyle(style);
}
export function followBackgroundStyle() {
  applyBackgroundStyle(readBackgroundStyle());
  window.addEventListener("storage", (event) => {
    if (event.key === backgroundStyleKey || event.key === null)
      applyBackgroundStyle(readBackgroundStyle());
  });
}
