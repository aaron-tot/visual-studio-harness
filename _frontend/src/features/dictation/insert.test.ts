import { describe, expect, test } from "bun:test";
import type { DictationAction } from "@shared/types";
import { fitToContext, insertAtCaret, renderActions } from "./insert";

const say = (value: string): DictationAction[] => [{ kind: "text", value }];

describe("renderActions", () => {
  test("joins spoken punctuation into the text", () => {
    const actions: DictationAction[] = [
      { kind: "text", value: "hello" },
      { kind: "text", value: "," },
      { kind: "text", value: " world" },
      { kind: "text", value: "." },
    ];
    expect(renderActions(actions)).toEqual({ text: "hello, world.", stop: false });
  });

  test("turns key actions into characters", () => {
    expect(renderActions([{ kind: "key", value: "Enter" }]).text).toBe("\n");
    expect(renderActions([{ kind: "key", value: "space" }]).text).toBe(" ");
  });

  test("reports a spoken stop", () => {
    expect(renderActions([{ kind: "stop" }]).stop).toBe(true);
  });
});

describe("fitToContext", () => {
  test("adds one separating space after a word", () => {
    expect(fitToContext("hello", "world")).toBe(" world");
  });

  test("does not double a space", () => {
    expect(fitToContext("hello ", "world")).toBe("world");
  });

  test("capitalises at the start of the composer", () => {
    expect(fitToContext("", "hello there")).toBe("Hello there");
  });

  test("lowercases mid-sentence", () => {
    expect(fitToContext("I said ", "Hello")).toBe("hello");
  });

  test("capitalises after a sentence end", () => {
    expect(fitToContext("Done. ", "next one")).toBe("Next one");
  });
});

describe("insertAtCaret", () => {
  test("inserts where the caret is, not at the end", () => {
    const result = insertAtCaret("hello world", 5, say("there"), "");
    expect(result.value).toBe("hello there world");
    expect(result.caret).toBe("hello there".length);
  });

  test("honours a selection by inserting at its start", () => {
    const result = insertAtCaret("one two", 4, say("three"), "");
    expect(result.value).toBe("one three two");
  });

  test("keeps text typed while the engine was decoding", () => {
    const typed = "note: hello ";
    const result = insertAtCaret(typed, typed.length, say("world"), "");
    expect(result.value).toBe("note: hello world");
  });

  test("deletes the previous word on delete_last", () => {
    const result = insertAtCaret("keep this", 9, [{ kind: "delete_last" }], "");
    expect(result.value).toBe("keep ");
    expect(result.caret).toBe(5);
  });

  test("undoes the last insertion", () => {
    const first = insertAtCaret("", 0, say("hello there"), "");
    const second = insertAtCaret(first.value, first.caret, [{ kind: "undo" }], first.inserted);
    expect(second.value).toBe("");
    expect(second.caret).toBe(0);
  });

  test("leaves the value alone when undo has nothing to undo", () => {
    const result = insertAtCaret("hello", 5, [{ kind: "undo" }], "not-there");
    expect(result.value).toBe("hello");
  });

  test("clamps a caret that points past the end", () => {
    const result = insertAtCaret("hi", 99, say("there"), "");
    expect(result.value).toBe("hi there");
  });
});
