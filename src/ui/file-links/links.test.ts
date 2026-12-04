import { describe, expect, it } from "vitest";
import { toBlocks } from "../timeline/blocks.js";
import {
  chatFiles,
  fileResolver,
  linkifyMarkdown,
  markdownUrlLabels,
  timelineLinks,
} from "./links.js";

function tool(
  callId: string,
  detail: {
    type: "read" | "edit" | "write";
    filePath: string;
    offset?: number;
  },
) {
  return {
    type: "tool_call" as const,
    callId,
    name: detail.type,
    status: "completed" as const,
    error: null,
    detail,
  };
}
const blocks = toBlocks(
  [
    { type: "user_message" as const, text: "look at user/only.ts" },
    tool("r", { type: "read", filePath: "/repo/src/read.ts", offset: 40 }),
    {
      type: "assistant_message" as const,
      text: "Changed `src/a.ts:12` and see https://x.dev/b.ts",
    },
    tool("e", { type: "edit", filePath: "/repo/src/edit.ts" }),
    {
      type: "assistant_message" as const,
      text: "\n\nAlso ~/notes/n.md and src/a.ts again.",
    },
  ].map((item, index) => ({ seq: index + 1, item })),
);

describe("timelineLinks", () => {
  it("takes explicit tool paths as verified and assistant mentions as candidates", () => {
    const links = timelineLinks(blocks, "/repo");
    expect(
      links.map((link) => [link.path, link.line, link.source, link.raw]),
    ).toEqual([
      ["/repo/src/read.ts", 40, "tool", "/repo/src/read.ts"],
      ["/repo/src/a.ts", 12, "text", "src/a.ts:12"],
      ["/repo/src/edit.ts", null, "tool", "/repo/src/edit.ts"],
      ["~/notes/n.md", null, "text", "~/notes/n.md"],
      ["/repo/src/a.ts", null, "text", "src/a.ts"],
    ]);
  });
});

describe("chatFiles", () => {
  it("lists existing files most recent first, once per path and line", () => {
    const links = timelineLinks(blocks, "/repo");
    const exists = (path: string) => path !== "~/notes/n.md";
    expect(
      chatFiles(
        links,
        (link) => link.source === "tool" || exists(link.path),
      ).map((link) => `${link.path}:${link.line ?? ""}`),
    ).toEqual([
      "/repo/src/a.ts:",
      "/repo/src/edit.ts:",
      "/repo/src/a.ts:12",
      "/repo/src/read.ts:40",
    ]);
  });
});

describe("linkifyMarkdown", () => {
  const isFile = (path: string) => path.startsWith("/repo/src/");
  it("turns existing paths and path-only code spans into self-labelled links", () => {
    expect(
      linkifyMarkdown(
        "Edit src/a.ts:3, `src/b.ts` and `run src/c.ts`; not lib/x.ts.",
        "/repo",
        isFile,
      ),
    ).toBe(
      "Edit [src/a.ts:3](src/a.ts:3), [src/b.ts](src/b.ts) and `run src/c.ts`; not lib/x.ts.",
    );
  });
  it("leaves fenced code, existing links, autolinks and URLs alone", () => {
    const text =
      "```ts\nimport 'src/a.ts'\n```\n[src/a.ts](https://x) <https://x/src/a.ts> https://y/src/a.ts\n~~~\nsrc/b.ts\n~~~\nsrc/b.ts";
    expect(linkifyMarkdown(text, "/repo", isFile)).toBe(
      "```ts\nimport 'src/a.ts'\n```\n[src/a.ts](https://x) <https://x/src/a.ts> https://y/src/a.ts\n~~~\nsrc/b.ts\n~~~\n[src/b.ts](src/b.ts)",
    );
  });
  it("skips names markdown would read as emphasis", () => {
    expect(linkifyMarkdown("src/__init__.py", "/repo", isFile)).toBe(
      "src/__init__.py",
    );
  });
  it("rewrites Gemini file:// markdown links to label plus line range", () => {
    const text =
      "In [agent_login.ts](file:///repo/src/auth/agent_login.ts#L122-L146), [`bmt_connect.ts`](file:///repo/src/auth/bmt_connect.ts#L136), [plain.ts](file:///repo/src/plain.ts), [kept.ts:10-20](file:///repo/src/kept.ts#L10-L20), and [missing.ts](file:///repo/lib/missing.ts#L1).";
    expect(linkifyMarkdown(text, "/repo", isFile)).toBe(
      "In [agent_login.ts:122-146](agent_login.ts:122-146), [bmt_connect.ts:136](bmt_connect.ts:136), [plain.ts](plain.ts), [kept.ts:10-20](kept.ts:10-20), and [missing.ts](file:///repo/lib/missing.ts#L1).",
    );
  });
  it("rewrites plain-text label (file://...) and bare file:// URIs", () => {
    const text =
      "In agent_login.ts (file:///repo/src/auth/agent_login.ts#L122-L146), (bmt_connect.ts (file:///repo/src/auth/bmt_connect.ts#L136-L141)), and see file:///repo/src/other.ts#L9.";
    expect(linkifyMarkdown(text, "/repo", isFile)).toBe(
      "In [agent_login.ts:122-146](agent_login.ts:122-146), ([bmt_connect.ts:136-141](bmt_connect.ts:136-141)), and see [src/other.ts:9](src/other.ts:9).",
    );
  });
  it("handles markdown file links whose labels contain spaces or parens", () => {
    const text =
      "See [the login handler](file:///repo/src/auth/agent_login.ts#L122-L146) and [agent_login.ts (lines 122-146)](file:///repo/src/auth/agent_login.ts#L122-L146).";
    expect(linkifyMarkdown(text, "/repo", isFile)).toBe(
      "See [the login handler:122-146](<the login handler:122-146>) and [agent_login.ts (lines 122-146)](<agent_login.ts (lines 122-146)>).",
    );
  });
});

describe("fileResolver", () => {
  it("trusts tool paths, asks the verifier for text mentions and resolves screen mentions", async () => {
    const { fileResolver } = await import("./links.js");
    const { findPathMentions } = await import("./detect.js");
    const resolver = fileResolver(
      timelineLinks(blocks, "/repo"),
      "/repo",
      (path) => path === "/repo/src/a.ts",
    );
    expect(resolver.isFile("/repo/src/read.ts")).toBe(true);
    expect(resolver.isFile("/repo/src/a.ts")).toBe(true);
    expect(resolver.isFile("~/notes/n.md")).toBe(false);
    const [mention] = findPathMentions("at src/a.ts:9:2");
    if (!mention) throw Error("no mention");
    expect(resolver.resolve(mention)).toEqual({
      path: "/repo/src/a.ts",
      line: 9,
      col: 2,
      raw: "src/a.ts:9:2",
      source: "text",
    });
    expect(resolver.files().map((link) => link.raw)).toEqual([
      "src/a.ts",
      "/repo/src/edit.ts",
      "src/a.ts:12",
      "/repo/src/read.ts",
    ]);
  });
});

describe("chat links", () => {
  const chat = toBlocks(
    [
      {
        type: "assistant_message" as const,
        text: "Read [the guide](https://x.dev/guide) and [src/a.ts](src/a.ts).",
      },
    ].map((item, index) => ({ seq: index + 1, item })),
  );
  const resolver = fileResolver(
    timelineLinks(chat, "/repo"),
    "/repo",
    (path) => path === "/repo/src/a.ts",
    markdownUrlLabels(chat),
  );
  it("collects only web link targets by their label", () => {
    expect([...markdownUrlLabels(chat)]).toEqual([
      ["the guide", "https://x.dev/guide"],
    ]);
  });
  it("resolves a markdown link's label on screen to its URL", () => {
    const line = "Read the guide and src/a.ts.";
    expect(resolver.resolveAt(line, 8)).toEqual({
      kind: "url",
      url: "https://x.dev/guide",
      raw: "the guide",
    });
    expect(resolver.resolveAt("Read theguidebook", 8)).toBeNull();
  });
  it("resolves a URL and a path on the same row, URLs first", () => {
    const line = "see https://y.dev/src/a.ts then src/a.ts:3";
    expect(
      resolver.linksIn(line).map((span) => [span.start, span.link.kind]),
    ).toEqual([
      [4, "url"],
      [32, "file"],
    ]);
    expect(resolver.resolveAt(line, 10)).toMatchObject({
      kind: "url",
      url: "https://y.dev/src/a.ts",
    });
    expect(resolver.resolveAt(line, 34)).toMatchObject({
      kind: "file",
      path: "/repo/src/a.ts",
      line: 3,
    });
  });

  it("extracts and resolves Gemini markdown and plain-text file:// links", () => {
    const cwd = "/Users/anhmai/.paseo/worktrees/1dk3muxs/clumsy-gorilla";
    const loginPath = `${cwd}/apps/api/src/services/integrations/loadboard_auth/agent_login.ts`;
    const bmtPath = `${cwd}/apps/api/src/services/integrations/loadboard_auth/bmt_connect.ts`;
    const tsPath = `${cwd}/apps/bookmytruck/components/brokers/partner-boards/truckstop_connect.ts`;
    const geminiChat = toBlocks(
      [
        {
          type: "assistant_message" as const,
          text:
            `In [agent_login.ts](file://${loginPath}#L122-L146), ` +
            `([bmt_connect.ts](file://${bmtPath}#L136-L141)), ` +
            `and (truckstop_connect.ts (file://${tsPath}#L171-L176)). ` +
            `Also [agent_login.ts](file://${loginPath}).`,
        },
      ].map((item, index) => ({ seq: index + 1, item })),
    );
    const links = timelineLinks(geminiChat, cwd);
    expect(links.map((l) => [l.path, l.line, l.raw])).toEqual([
      [loginPath, 122, "agent_login.ts:122-146"],
      [bmtPath, 136, "bmt_connect.ts:136-141"],
      [tsPath, 171, "truckstop_connect.ts:171-176"],
      [loginPath, null, "agent_login.ts"],
    ]);
    const existing = new Set([loginPath, bmtPath, tsPath]);
    const geminiResolver = fileResolver(links, cwd, (path) =>
      existing.has(path),
    );
    const rendered =
      "In agent_login.ts:122-146, (bmt_connect.ts:136-141), and (truckstop_connect.ts:171-176). Also agent_login.ts.";
    expect(
      geminiResolver
        .linksIn(rendered)
        .map((s) => [
          s.raw,
          s.link.kind === "file" ? s.link.path : "",
          s.link.kind === "file" ? s.link.line : null,
        ]),
    ).toEqual([
      ["agent_login.ts:122-146", loginPath, 122],
      ["bmt_connect.ts:136-141", bmtPath, 136],
      ["truckstop_connect.ts:171-176", tsPath, 171],
      ["agent_login.ts", loginPath, null],
    ]);
    expect(
      geminiResolver.resolveAt(
        `In [agent_login.ts](file://${loginPath}#L122-L146)`,
        6,
      ),
    ).toMatchObject({ kind: "file", path: loginPath, line: 122 });
    expect(
      geminiResolver.resolveAt(
        `In truckstop_connect.ts (file://${tsPath}#L171-L176)`,
        6,
      ),
    ).toMatchObject({ kind: "file", path: tsPath, line: 171 });
    // A basename label must not hijack a full path ending in that basename.
    const fullPathLine = `Edit apps/api/src/services/integrations/loadboard_auth/agent_login.ts`;
    expect(geminiResolver.linksIn(fullPathLine).map((s) => s.raw)).toEqual([
      "apps/api/src/services/integrations/loadboard_auth/agent_login.ts",
    ]);
  });

  it("supports Claude, Codex, and Gemini formats together, including label-only line numbers", () => {
    const cwd = "/repo";
    const client = `${cwd}/apps/api/src/lib/external_loadboards/clients/truckstop_external_load_board_client.ts`;
    const other = `${cwd}/apps/api/src/other.ts`;
    const mixed = toBlocks(
      [
        {
          type: "assistant_message" as const,
          text:
            "Claude: `apps/api/src/lib/external_loadboards/clients/truckstop_external_load_board_client.ts:246`. " +
            `Codex: [apps/api/src/other.ts:12](${other}) and [other.ts](${other}#L18-L22). ` +
            `Gemini: [truckstop_external_load_board_client.ts](file://${client}#L246-L260).`,
        },
      ].map((item, index) => ({ seq: index + 1, item })),
    );
    const links = timelineLinks(mixed, cwd);
    expect(links.map((l) => [l.path, l.line, l.raw])).toEqual([
      [
        client,
        246,
        "apps/api/src/lib/external_loadboards/clients/truckstop_external_load_board_client.ts:246",
      ],
      [other, 12, "apps/api/src/other.ts:12"],
      [other, 18, "other.ts:18-22"],
      [client, 246, "truckstop_external_load_board_client.ts:246-260"],
    ]);
  });

  it("detects and resolves file paths, labels, and URLs wrapped across screen rows", () => {
    const cwd = "/repo";
    const client = `${cwd}/apps/api/src/lib/external_loadboards/clients/truckstop_external_load_board_client.ts`;
    const wrappedChat = toBlocks(
      [
        {
          type: "assistant_message" as const,
          text:
            "- **Their equipment types can't match:** `mapTruckstopEquipmentCode` in " +
            "`apps/api/src/lib/external_loadboards/clients/truckstop_external_load_board_client.ts:246` only returns. " +
            `See [the login handler](file://${client}#L12-L20) and https://example.com/docs/ and https://github.com/org/repo/pull/1234/files.`,
        },
      ].map((item, index) => ({ seq: index + 1, item })),
    );
    const wrappedResolver = fileResolver(
      timelineLinks(wrappedChat, cwd),
      cwd,
      (path) => path === client,
      markdownUrlLabels(wrappedChat),
    );
    const rows = [
      " - Their equipment types can't match: every search asked for FLATBED_HOTSHOT,   ",
      "   STRAIGHT_BOX_TRUCK, VAN_HOTSHOT. mapTruckstopEquipmentCode in apps/api/src/  ",
      "   lib/external_loadboards/clients/truckstop_external_load_board_client.ts:246  ",
      "   only returns STRAIGHT_BOX_TRUCK. See the login                               ",
      "   handler:12-20 and Visit https://example.com/docs/                            ",
      "   and check https://github.com/org/repo/pull/                                  ",
      "   1234/files for details.                                                      ",
    ];
    const spans = wrappedResolver.linksInRows(rows);
    expect(
      spans.map((s) => [
        s.row,
        s.col,
        s.raw,
        s.link.kind === "file" ? s.link.line : s.link.url,
      ]),
    ).toEqual([
      [
        1,
        65,
        "apps/api/src/lib/external_loadboards/clients/truckstop_external_load_board_client.ts:246",
        246,
      ],
      [3, 40, "the login handler:12-20", 12],
      [4, 27, "https://example.com/docs/", "https://example.com/docs/"],
      [
        5,
        13,
        "https://github.com/org/repo/pull/1234/files",
        "https://github.com/org/repo/pull/1234/files",
      ],
    ]);
    // Clicking either row of the wrapped path resolves to the same file link.
    expect(wrappedResolver.resolveInRows(rows, 1, 70)).toMatchObject({
      kind: "file",
      path: client,
      line: 246,
    });
    expect(wrappedResolver.resolveInRows(rows, 2, 10)).toMatchObject({
      kind: "file",
      path: client,
      line: 246,
    });
    expect(wrappedResolver.resolveInRows(rows, 4, 5)).toMatchObject({
      kind: "file",
      path: client,
      line: 12,
    });
  });
});
