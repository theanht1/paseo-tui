import { describe, expect, it } from "vitest";
import { isClosedFence, mermaidText } from "./diagram.js";

describe("isClosedFence", () => {
  it.each([
    ["```mermaid\ngraph TD\n```", true],
    ["```mermaid\ngraph TD", false],
    ["~~~mermaid\ngraph TD\n~~~", true],
    ["```mermaid\ngraph TD\n````", true],
    ["````mermaid\ngraph TD\n```", false],
    ["```mermaid", false],
    ["```mermaid title\ngraph TD\n```", true],
    ["```mermaid\ngraph TD\n~~~", false],
  ])("recognizes closure of %j as %s", (raw, closed) => {
    expect(isClosedFence(raw)).toBe(closed);
  });
});

describe("mermaidText", () => {
  it("draws labeled boxes without ANSI escapes or trailing spaces", () => {
    const text = mermaidText("graph TD\nA[Start] --> B[Finish]");
    expect(text).toContain("Start");
    expect(text).toContain("Finish");
    expect(text).toMatch(/[┌┐└┘─│]/);
    expect(text).not.toContain("\u001b");
    expect(text).not.toMatch(/[ \t]+$/m);
    expect(text).not.toMatch(/\n$/);
  });

  it.each(['pie\n  "Tea" : 3', "gantt\n  title Schedule", "", "not a diagram"])(
    "returns null for unsupported or invalid source %j",
    (source) => {
      expect(mermaidText(source)).toBeNull();
    },
  );
});
