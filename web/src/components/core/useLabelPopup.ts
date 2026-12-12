import { useLayoutEffect, type RefObject } from "react";

/** Measure the highlighted mirror, which wraps exactly like the textarea.
 * A fixed popup follows the insertion line, even above a software keyboard. */
export function useLabelPopup(
  editor: RefObject<HTMLTextAreaElement | null>,
  id: string,
  open: boolean,
  caret: number,
  active: number,
  body: string,
) {
  useLayoutEffect(() => {
    const input = editor.current;
    const mirror = input?.previousElementSibling;
    const menu = document.getElementById(id);
    if (!open || !input || !mirror || !menu) return;
    const viewport = window.visualViewport;
    const place = () => {
      const nodes = document.createTreeWalker(mirror, NodeFilter.SHOW_TEXT);
      let node = nodes.nextNode(),
        remaining = caret;
      while (node && remaining > (node.textContent?.length ?? 0)) {
        remaining -= node.textContent?.length ?? 0;
        node = nodes.nextNode();
      }
      if (!node) return;
      const range = document.createRange();
      range.setStart(node, remaining);
      range.collapse(true);
      if (!range.getBoundingClientRect) return;
      const point = range.getBoundingClientRect();
      const bounds = input.getBoundingClientRect();
      const top = (viewport?.offsetTop ?? 0) + 8;
      const left = (viewport?.offsetLeft ?? 0) + 8;
      const bottom = top + (viewport?.height ?? innerHeight) - 16;
      const right = left + (viewport?.width ?? innerWidth) - 16;
      const lineTop = point.height ? point.top : bounds.top;
      let lineBottom = point.height ? point.bottom : bounds.bottom;
      // Preserve direct access to the insert tools beside a short draft.
      // In long notes stay anchored at the caret, far above the toolbar.
      const tools = input
        .closest(".composer, .note-editor")
        ?.querySelector(".composer-tools > .row")
        ?.getBoundingClientRect();
      if (
        tools &&
        tools.bottom > lineBottom &&
        tools.top - lineBottom < 90 &&
        bottom - tools.bottom > 72
      )
        lineBottom = tools.bottom;
      const below = bottom - lineBottom - 6;
      const above = lineTop - top - 6;
      const up = below < 190 && above > below;
      const width = Math.min(
        right - left,
        Math.max(220, Math.min(380, bounds.width)),
      );
      menu.style.width = width + "px";
      menu.style.left =
        Math.max(left, Math.min(bounds.left, right - width)) + "px";
      menu.style.maxHeight =
        Math.min(bottom - top, Math.max(56, up ? above : below), 340) + "px";
      menu.style.top =
        Math.max(
          top,
          Math.min(
            bottom - menu.offsetHeight,
            up ? lineTop - 6 - menu.offsetHeight : lineBottom + 6,
          ),
        ) + "px";
      const item = menu.children[active] as HTMLElement | undefined;
      if (!item) return;
      if (item.offsetTop < menu.scrollTop) menu.scrollTop = item.offsetTop;
      else if (
        item.offsetTop + item.offsetHeight >
        menu.scrollTop + menu.clientHeight
      )
        menu.scrollTop = item.offsetTop + item.offsetHeight - menu.clientHeight;
    };
    place();
    const resize =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    resize?.observe(input);
    const targets = [window, viewport];
    for (const target of targets) {
      target?.addEventListener("scroll", place);
      target?.addEventListener("resize", place);
    }
    return () => {
      resize?.disconnect();
      for (const target of targets) {
        target?.removeEventListener("scroll", place);
        target?.removeEventListener("resize", place);
      }
    };
  }, [editor, id, open, caret, active, body]);
}
