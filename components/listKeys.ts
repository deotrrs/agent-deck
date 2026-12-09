/*
 * Markdown list typing in a textarea, the way chat apps do it:
 * - a new line inside a list item starts the next item ("- ", "2. ", "- [ ] ")
 * - a new line on an empty item moves it out a level, or ends the list (the marker is removed)
 * - Tab / Shift+Tab on a list line nests it under the item above, or moves it back out
 * Edits go through execCommand so the browser's undo still works and React's onChange fires.
 */

const ITEM = /^([ \t]*)([-*+]|(\d{1,9})([.)]))([ \t]+)(\[[ xX]\][ \t]+)?/;

type Line = { start: number; end: number; text: string };

function lineAt(value: string, pos: number): Line {
  const start = value.lastIndexOf("\n", pos - 1) + 1;
  const nl = value.indexOf("\n", pos);
  const end = nl === -1 ? value.length : nl;
  return { start, end, text: value.slice(start, end) };
}

/** Replace value[from, to) with text, keeping undo. */
export function replace(el: HTMLTextAreaElement, from: number, to: number, text: string) {
  el.focus();
  el.setSelectionRange(from, to);
  const ok = text ? document.execCommand("insertText", false, text) : from === to || document.execCommand("delete");
  if (!ok) {
    el.setRangeText(text, from, to, "end");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }
}

/** Start the next list item. False when the caret isn't in a list item, so the caller does a plain new line. */
export function continueList(el: HTMLTextAreaElement): boolean {
  const { selectionStart: a, selectionEnd: b, value } = el;
  if (a !== b) return false;
  const line = lineAt(value, a);
  const m = ITEM.exec(line.text);
  if (!m || a - line.start < m[0].length) return false;
  const [marker, indent, bullet, num, delim, gap, task] = m;
  if (!line.text.slice(marker.length).trim()) {
    // An empty item moves out a level, and at the left it ends the list.
    if (!indent || !indentList(el, true)) replace(el, line.start, line.end, "");
    return true;
  }
  const next = num ? `${parseInt(num, 10) + 1}${delim}` : bullet;
  replace(el, a, a, `\n${indent}${next}${gap}${task ? "[ ] " : ""}`);
  return true;
}

/** Tab / Shift+Tab on a list line. False when it isn't one, so Tab still moves focus. */
export function indentList(el: HTMLTextAreaElement, out: boolean): boolean {
  const { selectionStart: a, selectionEnd: b, value } = el;
  const line = lineAt(value, a);
  if (b > line.end) return false; // a selection over several lines
  const m = ITEM.exec(line.text);
  if (!m) return false;
  const width = m[1].length;
  // The list line above with a smaller indent is the parent; nesting lines up with its text.
  let target = 0;
  for (let end = line.start - 1; end > 0; ) {
    const above = lineAt(value, end);
    const pm = ITEM.exec(above.text);
    if (pm) {
      const w = pm[1].length;
      if (out ? w < width : w <= width) {
        target = out ? w : w + pm[2].length + pm[5].length;
        break;
      }
    } else if (!above.text.trim() || !/^\s/.test(above.text)) break; // left the list
    end = above.start - 1;
  }
  if (target === width || (!out && target < width)) return false; // nothing to nest under, or already at the left
  setIndent(el, line, width, target, a, b);
  return true;
}

function setIndent(el: HTMLTextAreaElement, line: Line, from: number, to: number, a: number, b: number) {
  replace(el, line.start, line.start + from, " ".repeat(to));
  const d = to - from;
  el.setSelectionRange(Math.max(line.start + to, a + d), Math.max(line.start + to, b + d));
}
