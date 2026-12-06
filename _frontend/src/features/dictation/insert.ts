import type { DictationAction } from "@shared/types";

/**
 * Pure text rules for putting dictated speech into the composer.
 *
 * Kept free of React and the DOM so the behaviour can be reasoned about (and
 * tested) without a browser: the caller supplies the current value, the caret
 * and the actions, and gets back the next value and caret.
 */

export interface InsertResult {
  value: string;
  caret: number;
  /** Exactly what was inserted, so "undo that" can remove it again. */
  inserted: string;
  /** Set when a spoken command asked for dictation to stop. */
  stop: boolean;
}

const SENTENCE_END = /[.!?…]\s*$/;
const WORD_START = /[A-Za-z0-9]/;
const WORD_CHAR = /[A-Za-z0-9']/;

/** Render the actions of one utterance into the text they contribute. */
export function renderActions(actions: DictationAction[]): { text: string; stop: boolean } {
  let text = "";
  let stop = false;
  for (const action of actions) {
    switch (action.kind) {
      case "text":
        text += action.value ?? "";
        break;
      case "key":
        text += keyText(action.value);
        break;
      case "stop":
        stop = true;
        break;
      default:
        // delete_last and undo are applied by insertAtCaret, not as text
        break;
    }
  }
  return { text, stop };
}

function keyText(value: string | undefined): string {
  switch (value) {
    case "Enter":
    case "Return":
      return "\n";
    case "Tab":
      return "\t";
    case "space":
      return " ";
    default:
      return "";
  }
}

/**
 * One space where words would otherwise collide, and a capital letter where a
 * sentence starts. `after` is the text that follows the insertion point, which
 * matters when dictating into the middle of an existing sentence.
 */
export function fitToContext(before: string, text: string, after = ""): string {
  if (!text) return text;
  let fitted = text;
  const startsWord = WORD_START.test(fitted[0] ?? "");
  const needsSpace = before.length > 0 && !/\s$/.test(before) && startsWord;
  const startsSentence = before.length === 0 || SENTENCE_END.test(before);
  if (startsSentence) fitted = fitted.charAt(0).toUpperCase() + fitted.slice(1);
  else if (startsWord) fitted = fitted.charAt(0).toLowerCase() + fitted.slice(1);
  const endsWord = WORD_START.test(fitted.charAt(fitted.length - 1));
  const needsTrailing = endsWord && WORD_START.test(after.charAt(0));
  return `${needsSpace ? " " : ""}${fitted}${needsTrailing ? " " : ""}`;
}

/** Apply the actions of one utterance at the caret. */
export function insertAtCaret(
  value: string,
  caret: number,
  actions: DictationAction[],
  lastInsertion: string,
): InsertResult {
  const deletion = actions.filter((action) => action.kind === "delete_last" || action.kind === "undo");
  const { text, stop } = renderActions(actions);

  let next = value;
  let at = clamp(caret, next.length);

  for (const action of deletion) {
    if (action.kind === "delete_last") {
      const cut = deleteLastWord(next, at);
      next = cut.value;
      at = cut.caret;
    } else {
      const undone = undoLastInsertion(next, at, lastInsertion);
      next = undone.value;
      at = undone.caret;
    }
  }

  if (!text) return { value: next, caret: at, inserted: "", stop };

  const fitted = fitToContext(next.slice(0, at), text, next.slice(at));
  const merged = next.slice(0, at) + fitted + next.slice(at);
  return { value: merged, caret: at + fitted.length, inserted: fitted, stop };
}

function deleteLastWord(value: string, caret: number): { value: string; caret: number } {
  let end = caret;
  while (end > 0 && /\s/.test(value[end - 1] ?? "")) end -= 1;
  let start = end;
  while (start > 0 && WORD_CHAR.test(value[start - 1] ?? "")) start -= 1;
  if (start === end) return { value: value.slice(0, caret - 1) + value.slice(caret), caret: Math.max(0, caret - 1) };
  return { value: value.slice(0, start) + value.slice(end), caret: start };
}

function undoLastInsertion(value: string, caret: number, lastInsertion: string): { value: string; caret: number } {
  if (!lastInsertion) return { value, caret };
  const end = caret;
  const start = end - lastInsertion.length;
  if (start < 0) return { value, caret };
  if (value.slice(start, end) !== lastInsertion) return { value, caret };
  return { value: value.slice(0, start) + value.slice(end), caret: start };
}

function clamp(value: number, max: number): number {
  if (Number.isNaN(value) || value < 0) return 0;
  return Math.min(value, max);
}
