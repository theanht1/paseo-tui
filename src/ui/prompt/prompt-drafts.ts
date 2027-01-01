export interface PromptDraft {
  text: string;
  /** The editor's offset: terminal cells, plus one per line break. */
  cursor: number;
}
/** The cursor offset at the end of `text`, as the editor counts it. */
type Measure = (text: string) => number;
export type DraftChange = (draft: PromptDraft, measure: Measure) => PromptDraft;
/** Changes the text of one prompt on screen. */
export type ApplyChange = (change: DraftChange) => void;
/** What a pending request does with the prompt's text: sends it, or adds to it. */
type RequestKind = "submit" | "take";
/** Unsent prompt text per agent, surviving the pane that shows it; kept for the session. */
export interface PromptDrafts {
  get(agentId: string): PromptDraft | undefined;
  /** Remembers the agent's prompt; empty text forgets it. */
  record(agentId: string, draft: PromptDraft): void;
  /** Registers a prompt on screen, which then makes the agent's changes itself. */
  attach(agentId: string, apply: ApplyChange): () => void;
  /** Changes the agent's prompt: on screen where it was opened last, else its saved draft. */
  change(agentId: string, change: DraftChange): void;
  /**
   * Takes text the host accepted out of the saved draft, and out of the prompt that
   * sent it or, once that is gone, the one opened last.
   */
  accepted(agentId: string, sent: string, sender: ApplyChange): void;
  /** Runs a request on the agent's prompt, which is pending until it settles. */
  track<T>(
    agentId: string,
    kind: RequestKind,
    request: () => Promise<T>,
  ): Promise<T>;
  /** Whether a request of this kind, or of any, is pending from any of the agent's prompts. */
  pending(agentId: string, kind?: RequestKind): boolean;
}
export function createPromptDrafts(measure: Measure): PromptDrafts {
  const drafts = new Map<string, PromptDraft>();
  const open: { agentId: string; apply: ApplyChange }[] = [];
  const requests = new Set<{ agentId: string; kind: RequestKind }>();
  function openedLast(agentId: string) {
    return open.findLast((prompt) => prompt.agentId === agentId);
  }
  function record(agentId: string, draft: PromptDraft) {
    if (draft.text) drafts.set(agentId, draft);
    else drafts.delete(agentId);
  }
  return {
    get: (agentId) => drafts.get(agentId),
    record,
    attach(agentId, apply) {
      const prompt = { agentId, apply };
      open.push(prompt);
      return () => {
        open.splice(open.indexOf(prompt), 1);
      };
    },
    change(agentId, change) {
      const prompt = openedLast(agentId);
      if (prompt) prompt.apply(change);
      else record(agentId, change(drafts.get(agentId) ?? EMPTY, measure));
    },
    accepted(agentId, sent, sender) {
      const remove: DraftChange = (draft, measure) =>
        withoutSent(draft, sent, measure);
      // The saved draft first: a prompt records its own text when it changes.
      const saved = drafts.get(agentId);
      if (saved) record(agentId, remove(saved, measure));
      const prompt =
        open.find(({ apply }) => apply === sender) ?? openedLast(agentId);
      prompt?.apply(remove);
    },
    async track(agentId, kind, request) {
      const entry = { agentId, kind };
      requests.add(entry);
      try {
        return await request();
      } finally {
        requests.delete(entry);
      }
    },
    pending: (agentId, kind) =>
      [...requests].some(
        (entry) =>
          entry.agentId === agentId && (kind ?? entry.kind) === entry.kind,
      ),
  };
}
const EMPTY: PromptDraft = { text: "", cursor: 0 };

/** The draft without the text just sent; the same draft when it no longer starts with it. */
export function withoutSent(
  draft: PromptDraft,
  sent: string,
  measure: Measure,
): PromptDraft {
  if (!draft.text.startsWith(sent)) return draft;
  const text = draft.text.slice(sent.length).trimStart();
  const afterCursor = measure(draft.text) - draft.cursor;
  return { text, cursor: Math.max(0, measure(text) - afterCursor) };
}
/**
 * The text the file editor left, and below it what the draft gained since the editor
 * opened on `original`, or the whole draft when it does not start with that.
 */
export function withEdited(
  draft: PromptDraft,
  original: string,
  edited: string,
  measure: Measure,
): PromptDraft {
  // Text added to a blank draft replaces it.
  const before = original.trim() ? original : "";
  const added = draft.text.startsWith(before)
    ? draft.text.slice(before.length).replace(/^\n/, "")
    : draft.text;
  const result = { text: edited, cursor: measure(edited) };
  return added.trim() ? withAppended(result, added, measure) : result;
}
/** The draft with `text` on a new line below it, and the cursor at the end. */
export function withAppended(
  draft: PromptDraft,
  text: string,
  measure: Measure,
): PromptDraft {
  const next = draft.text.trim() ? `${draft.text}\n${text}` : text;
  return { text: next, cursor: measure(next) };
}
