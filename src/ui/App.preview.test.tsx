import { describe, expect, it } from "vitest";
import { agents, settle, setup } from "../test/app-harness.js";
import {
  agent,
  idleSubscription,
  NO_PROJECT_ACTIONS,
} from "../test/fixtures.js";
import type { AppProps } from "./App.js";

describe("opening rendered files", () => {
  it.each([false, true])(
    "opens HTML with an F hint (remote: %s) without an editor terminal",
    async (remote) => {
      const opened: string[] = [];
      const reads: unknown[] = [];
      const saved: unknown[] = [];
      const bytes = new TextEncoder().encode("<h1>report</h1>");
      const extra: Partial<AppProps> = {
        browser: {
          async open(path) {
            opened.push(path);
            return null;
          },
        },
        isRemoteAgent: () => remote,
        directories: {
          async list() {
            return [{ name: "report.html", kind: "file" }];
          },
        },
        agentFiles: {
          async read(agentId, path, options) {
            reads.push({ agentId, path, options });
            return { bytes, mime: "text/html" };
          },
        },
        localCopies: {
          async save(name, data) {
            saved.push({ name, data });
            return `/tmp/copy/${name}`;
          },
          async clear() {},
        },
      };
      const { app, test } = await setup(
        agents,
        24,
        false,
        {},
        undefined,
        undefined,
        undefined,
        undefined,
        extra,
        (id) =>
          id === "alpha"
            ? [{ type: "assistant_message", text: "See `report.html` now" }]
            : null,
      );
      app.stdin.write("\r");
      await settle();
      for (
        let i = 0;
        i < 100 && !app.lastFrame().includes("report.html");
        i++
      ) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        await settle();
      }
      expect(app.lastFrame()).toContain("report.html");
      app.stdin.write("F");
      await settle();
      expect(app.lastFrame()).toContain("HINT");
      app.stdin.write("a");
      await settle();
      expect(opened).toEqual([
        remote ? "/tmp/copy/report.html" : "/repo/one/report.html",
      ]);
      expect(reads).toEqual(
        remote
          ? [
              {
                agentId: "alpha",
                path: "/repo/one/report.html",
                options: { maxBytes: 64 * 1024 * 1024, timeoutMs: 0 },
              },
            ]
          : [],
      );
      expect(saved).toEqual(
        remote ? [{ name: "report.html", data: bytes }] : [],
      );
      expect(
        test.renderer.root.findDescendantById("tab:terminal:vim"),
      ).toBeFalsy();
      expect(app.lastFrame()).not.toContain("Terminal input");
    },
  );
});

describe("previewing markdown files", () => {
  async function previewSetup() {
    const opened: unknown[] = [];
    const reads: unknown[] = [];
    const vim = {
      id: "vim",
      workspaceId: "one",
      cwd: "/repo/one",
      name: "README.md",
    };
    let setTerminals: (terminals: (typeof vim)[]) => void = () => {};
    const management: NonNullable<AppProps["management"]> = {
      ...NO_PROJECT_ACTIONS,
      baseBranches: async () => ({ branches: [], defaultBranch: null }),
      createWorkspace: async () => {
        throw Error("Unexpected");
      },
      createAgent: async () => agent("a"),
      createTerminal: async () => {
        throw Error("Unexpected");
      },
      openFile: async (workspace, editor) => {
        opened.push({ workspace: workspace.id, editor });
        setTerminals([vim]);
        return vim;
      },
      renameWorkspace: async () => {},
      closeTab: async () => {},
      archiveWorkspace: async () => {},
      renameTab: async () => {},
    };
    const result = await setup(
      agents,
      24,
      false,
      {},
      undefined,
      {
        ref: (terminal) => {
          const id = typeof terminal === "string" ? terminal : terminal.id;
          return {
            id,
            current: () => null,
            refresh: async () => null,
            write: (data: string) => data.length,
            sendKeys: () => 0,
            capture: async () => ({
              terminalId: id,
              requestId: "r",
              lines: ["~ vim buffer"],
              totalLines: 1,
            }),
            rename: async () => {},
            subscribe: idleSubscription,
            kill: async () => {},
          };
        },
      },
      management,
      undefined,
      {
        directories: {
          async list() {
            return [{ name: "README.md", kind: "file" }];
          },
        },
        agentFiles: {
          async read(agentId, path, options) {
            reads.push({ agentId, path, options });
            return {
              bytes: new TextEncoder().encode(
                "# Release notes\n\n| Name | Value |\n| --- | --- |\n| cell | result |\n",
              ),
              mime: "text/markdown",
            };
          },
        },
      },
      (id) =>
        id === "alpha"
          ? [{ type: "assistant_message", text: "Read `README.md` first" }]
          : null,
    );
    setTerminals = result.setTerminals;
    const { app } = result;
    app.stdin.write("\r");
    await settle();
    for (let i = 0; i < 100 && !app.lastFrame().includes("first"); i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      await settle();
    }
    async function openPreview() {
      app.stdin.write("F");
      await settle();
      app.stdin.write("a");
      for (
        let i = 0;
        i < 50 && !app.lastFrame().includes("Release notes");
        i++
      ) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        await settle();
      }
    }
    return { ...result, opened, reads, openPreview };
  }

  it("shows a README.md link rendered in the preview, not in an editor", async () => {
    const { app, test, opened, reads, openPreview } = await previewSetup();
    await openPreview();
    const frame = app.lastFrame();
    expect(frame).toContain("/repo/one/README.md");
    expect(frame).toContain("Release notes");
    expect(frame).toContain("cell");
    expect(frame).not.toContain("| ---");
    expect(frame).not.toContain("Read README.md first");
    expect(reads).toEqual([
      {
        agentId: "alpha",
        path: "/repo/one/README.md",
        options: { maxBytes: 2 * 1024 * 1024 },
      },
    ]);
    expect(opened).toEqual([]);
    expect(
      test.renderer.root.findDescendantById("tab:terminal:vim"),
    ).toBeFalsy();
  });

  it("closes the preview on e and opens the file in the editor", async () => {
    const { app, test, opened, openPreview } = await previewSetup();
    await openPreview();
    expect(app.lastFrame()).toContain("Release notes");
    expect(opened).toEqual([]);
    app.stdin.write("e");
    await settle();
    expect(opened).toEqual([
      {
        workspace: "one",
        editor: {
          name: "README.md",
          command: "vim",
          args: ["--", "/repo/one/README.md"],
        },
      },
    ]);
    await settle();
    expect(app.lastFrame()).not.toContain("Release notes");
    expect(app.lastFrame()).toContain("~ vim buffer");
    expect(
      test.renderer.root.findDescendantById("tab:terminal:vim"),
    ).toBeTruthy();
  });

  it("closes on q and hands keys back to the app", async () => {
    const { app, openPreview } = await previewSetup();
    await openPreview();
    expect(app.lastFrame()).toContain("Release notes");
    app.stdin.write("?");
    await settle();
    expect(app.lastFrame()).not.toContain("Keyboard shortcuts");
    app.stdin.write("q");
    await settle();
    expect(app.lastFrame()).not.toContain("Release notes");
    expect(app.lastFrame()).toContain("Read README.md first");
    app.stdin.write("?");
    await settle();
    expect(app.lastFrame()).toContain("Keyboard shortcuts");
  });

  it("keeps the prompt unfocused while the preview is open", async () => {
    const { app, openPreview } = await previewSetup();
    await openPreview();
    app.stdin.write("i");
    await settle();
    expect(app.lastFrame()).not.toContain("INSERT");
    expect(app.lastFrame()).toContain("Release notes");
  });
});
