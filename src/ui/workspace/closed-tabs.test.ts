import { expect, test } from "vitest";
import { agent } from "../../test/fixtures.js";
import { type ClosedTab, closedTab, takeClosed } from "./closed-tabs.js";

const entry = (id: string): ClosedTab => ({ kind: "agent", agent: agent(id) });

test("the last closed tab comes back first, skipping what is open or gone", () => {
  const stack = [entry("a"), entry("b"), entry("c")];
  const first = takeClosed(stack, (closed) =>
    closed.kind === "agent" ? closed.agent.id !== "c" : true,
  );
  expect(first?.tab).toEqual(entry("b"));
  expect(first?.rest).toEqual([entry("a")]);
  const second = takeClosed(first?.rest ?? [], () => true);
  expect(second?.tab).toEqual(entry("a"));
  expect(takeClosed(second?.rest ?? [], () => true)).toBeNull();
});

test("a closed terminal is not remembered; an archived session comes back view-only", () => {
  expect(
    closedTab({
      kind: "terminal",
      key: "terminal:t",
      terminal: { id: "t", workspaceId: "w", cwd: "/", name: "t" },
    }),
  ).toBeNull();
  const archived = agent("old", { archivedAt: "2026-11-02T00:00:00Z" });
  expect(
    closedTab({ kind: "agent", key: "agent:old", agent: archived }),
  ).toEqual({ kind: "archived", agent: archived });
});
