import { measureEditText } from "@opentui/core";
import { describe, expect, it } from "vitest";
import { deferred } from "../../test/fake-agent-port.js";
import {
  createPromptDrafts,
  type PromptDraft,
  type PromptDrafts,
  withAppended,
  withEdited,
  withoutSent,
} from "./prompt-drafts.js";

/** As the editor counts its cursor: cells, two per tab and one per line break. */
function cells(text: string) {
  return measureEditText(text, { widthMethod: "unicode" });
}
function draft(text: string, cursor = cells(text)): PromptDraft {
  return { text, cursor };
}

describe("taking sent text out of a draft", () => {
  it("keeps what was typed after it, with the cursor in the same place", () => {
    expect(withoutSent(draft("first more"), "first", cells)).toEqual(
      draft("more"),
    );
    expect(withoutSent(draft("first\n more", 8), "first", cells)).toEqual(
      draft("more", 1),
    );
    expect(withoutSent(draft("first", 2), "first", cells)).toEqual(draft(""));
  });
  it.each([
    ["你好你好", " abc", "abc", 3],
    ["ok ✅ done", " abc", "abc", 3],
    ["你好\n\t✅ 👩‍💻", "\n❤️ 好", "❤️ 好", 5],
    ["first", " a\tb", "a\tb", 4],
  ])("keeps the cursor at the end after %j", (sent, typed, text, cursor) => {
    expect(withoutSent(draft(sent + typed), sent, cells)).toEqual({
      text,
      cursor,
    });
  });
  it("keeps the cursor inside what was typed after wide text", () => {
    const typed = draft("你好 abc", cells("你好 a"));
    expect(withoutSent(typed, "你好", cells)).toEqual(draft("abc", 1));
    const inSent = draft("你好 abc", cells("你"));
    expect(withoutSent(inSent, "你好", cells)).toEqual(draft("abc", 0));
  });
  it("leaves a draft that no longer starts with it alone", () => {
    const edited = draft("not first");
    expect(withoutSent(edited, "first", cells)).toBe(edited);
  });
});

it("adds text on a new line below a draft, or replaces a blank one", () => {
  expect(withAppended(draft("draft", 1), "one", cells)).toEqual(
    draft("draft\none"),
  );
  expect(withAppended(draft(" "), "one", cells)).toEqual(draft("one"));
});

it.each([
  ["", "你好吗", "你好吗", 6],
  ["你", "✅\n好", "你\n✅\n好", 8],
  ["a\tb", "👩‍💻", "a\tb\n👩‍💻", 7],
])(
  "puts the cursor at the end of %j with %j below",
  (saved, added, text, cursor) => {
    expect(withAppended(draft(saved), added, cells)).toEqual({ text, cursor });
  },
);

describe("the file editor's text", () => {
  it.each([
    ["hi", "hi", "edited"],
    ["hi\none", "hi", "edited\none"],
    ["one", "", "edited\none"],
    ["one", " ", "edited\none"],
    [" ", " ", "edited"],
    ["other", "hi", "edited\nother"],
    ["", "hi", "edited"],
    [" ", "hi", "edited"],
  ])("replaces %j, opened on %j, with %j", (now, original, text) => {
    expect(withEdited(draft(now, 0), original, "edited", cells)).toEqual(
      draft(text),
    );
  });
  it("leaves what was added when everything else was deleted", () => {
    expect(withEdited(draft("hi\n你好"), "hi", "", cells)).toEqual(
      draft("你好"),
    );
  });
});

describe("accepted text", () => {
  /** A prompt on screen, which records its text when it changes. */
  function show(drafts: PromptDrafts, text: string) {
    const prompt = {
      text,
      apply(change: Parameters<PromptDrafts["change"]>[1]) {
        const next = change(draft(prompt.text), cells);
        if (next.text === prompt.text) return;
        prompt.text = next.text;
        drafts.record("a", next);
      },
    };
    return { prompt, close: drafts.attach("a", prompt.apply) };
  }
  it("leaves the prompt that sent it and the saved draft, once each", () => {
    const drafts = createPromptDrafts(cells);
    const sender = show(drafts, "go go");
    const other = show(drafts, "go");
    drafts.record("a", draft("go go"));
    drafts.accepted("a", "go", sender.prompt.apply);
    expect(sender.prompt.text).toBe("go");
    expect(other.prompt.text).toBe("go");
    expect(drafts.get("a")).toEqual(draft("go"));
  });
  it("leaves the saved draft and the open prompt once its sender is gone", () => {
    const drafts = createPromptDrafts(cells);
    const empty = show(drafts, "");
    const sender = show(drafts, "go go");
    drafts.record("a", draft("go go"));
    sender.close();
    drafts.accepted("a", "go", sender.prompt.apply);
    expect(drafts.get("a")).toEqual(draft("go"));
    expect(empty.prompt.text).toBe("");
    empty.close();
    drafts.accepted("a", "go", sender.prompt.apply);
    expect(drafts.get("a")).toBeUndefined();
  });
});

describe("pending requests", () => {
  it("are pending for their agent until every one settled, even by failing", async () => {
    const drafts = createPromptDrafts(cells);
    const taking = deferred<string>();
    const sending = deferred<void>();
    const taken = drafts.track("a", "take", () => taking.promise);
    expect(drafts.pending("a")).toBe(true);
    expect(drafts.pending("a", "submit")).toBe(false);
    expect(drafts.pending("b")).toBe(false);
    const sent = drafts.track("a", "submit", async () => {
      await sending.promise;
      throw Error("offline");
    });
    expect(drafts.pending("a", "submit")).toBe(true);
    sending.resolve();
    await expect(sent).rejects.toThrow("offline");
    expect(drafts.pending("a", "submit")).toBe(false);
    expect(drafts.pending("a")).toBe(true);
    taking.resolve("one");
    expect(await taken).toBe("one");
    expect(drafts.pending("a")).toBe(false);
  });
  it("end when the request throws at once", async () => {
    const drafts = createPromptDrafts(cells);
    const request = drafts.track("a", "submit", () => {
      throw Error("boom");
    });
    await expect(request).rejects.toThrow("boom");
    expect(drafts.pending("a")).toBe(false);
  });
});

describe("changing an agent's prompt", () => {
  it("changes the saved draft while no prompt is on screen", () => {
    const drafts = createPromptDrafts(cells);
    drafts.change("a", (saved, measure) => withAppended(saved, "one", measure));
    drafts.change("a", (saved, measure) => withAppended(saved, "two", measure));
    expect(drafts.get("a")).toEqual(draft("one\ntwo"));
    expect(drafts.get("b")).toBeUndefined();
    drafts.change("a", () => draft(""));
    expect(drafts.get("a")).toBeUndefined();
  });
  it("leaves it to the prompt opened last, until that is gone", () => {
    const drafts = createPromptDrafts(cells);
    const changed: string[] = [];
    const closeOld = drafts.attach("a", () => changed.push("old"));
    const closeNew = drafts.attach("a", () => changed.push("new"));
    drafts.change("a", () => draft("x"));
    closeNew();
    drafts.change("a", () => draft("x"));
    expect(changed).toEqual(["new", "old"]);
    expect(drafts.get("a")).toBeUndefined();
    closeOld();
    drafts.change("a", () => draft("x"));
    expect(drafts.get("a")).toEqual(draft("x"));
  });
});

describe("prompts whose answer was lost", () => {
  const since = "2026-11-01T00:00:00Z";
  function unsure(text: string, messageId: string, attached: object[] = []) {
    return { text, attached, since, extras: { messageId, attachments: [] } };
  }
  it("keeps one per text and attachments, from either pane of an agent", () => {
    const drafts = createPromptDrafts(cells);
    const image = {};
    drafts.change("a", () => draft("one"));
    drafts.addUnsure("a", unsure("one", "1"));
    drafts.addUnsure("a", unsure("two", "2"));
    drafts.addUnsure("a", unsure("one", "3", [image]));
    const id = (text: string, attached: object[] = []) =>
      drafts.unsure("a", text, attached)?.extras.messageId;
    expect([id("one"), id("two"), id("one", [image])]).toEqual(["1", "2", "3"]);
    expect(id("one", [{}])).toBeUndefined();
    expect(drafts.unsure("b", "one", [])).toBeUndefined();
    drafts.removeUnsure("a", unsure("two", "2"));
    expect([id("one"), id("two")]).toEqual(["1", undefined]);
  });
  it("forgets one once no prompt starts with it, not while text is added", () => {
    const drafts = createPromptDrafts(cells);
    drafts.change("a", () => draft("one"));
    drafts.addUnsure("a", unsure("one", "1"));
    drafts.change("a", () => draft("one more"));
    drafts.change("a", () => draft("one"));
    expect(drafts.unsure("a", "one", [])).toBeDefined();
    drafts.change("a", () => draft("on"));
    drafts.change("a", () => draft("one"));
    expect(drafts.unsure("a", "one", [])).toBeUndefined();
  });
});
