import { describe, expect, it } from "vitest";
import type { FileReadOptions } from "../../connection/ports.js";
import { type OutsideDeps, openOutside } from "./open-outside.js";

function setup() {
  const events: unknown[] = [];
  const bytes = new Uint8Array([1, 2]);
  const deps: OutsideDeps = {
    browser: {
      async open(path) {
        events.push(["open", path]);
        return null;
      },
    },
    files: {
      async read(agent: string, path: string, options: FileReadOptions) {
        events.push(["read", agent, path, options]);
        return { bytes, mime: "text/html" };
      },
    },
    copies: {
      async save(name, data) {
        events.push(["save", name, data]);
        return `/tmp/copy/${name}`;
      },
      async clear() {},
    },
    notify(text) {
      events.push(text);
    },
  };
  return { deps, events, bytes };
}
const remote = { kind: "system", path: "~/report.html", fetch: true } as const;

describe("openOutside", () => {
  it("opens local files without reading", async () => {
    const { deps, events } = setup();
    expect(
      await openOutside("a", { ...remote, fetch: false }, deps),
    ).toBeNull();
    expect(events).toEqual([["open", "~/report.html"]]);
  });
  it("announces and fetches remote bytes before saving and opening the copy", async () => {
    const { deps, events, bytes } = setup();
    expect(await openOutside("a", remote, deps)).toBeNull();
    expect(events).toEqual([
      "Fetching report.html…",
      [
        "read",
        "a",
        "~/report.html",
        { maxBytes: 64 * 1024 * 1024, timeoutMs: 0 },
      ],
      ["save", "report.html", bytes],
      ["open", "/tmp/copy/report.html"],
    ]);
  });
  it.each(["files", "copies"] as const)(
    "explains remote files without %s",
    async (key) => {
      const { deps } = setup();
      deps[key] = undefined;
      expect(await openOutside("a", remote, deps)).toBe(
        "report.html is not a text file and lives on another machine",
      );
    },
  );
  it("explains files exceeding the transfer cap", async () => {
    const { deps } = setup();
    deps.files = {
      async read() {
        throw Error("File is too large to display");
      },
    };
    expect(
      await openOutside("a", { ...remote, path: "/video.mp4" }, deps),
    ).toBe("video.mp4 is larger than 64 MB");
  });
  it.each(["read", "save"])(
    "returns a %s error with the file name",
    async (operation) => {
      const { deps } = setup();
      if (operation === "read")
        deps.files = {
          async read() {
            throw Error("denied");
          },
        };
      else
        deps.copies = {
          async save() {
            throw Error("denied");
          },
          async clear() {},
        };
      expect(await openOutside("a", remote, deps)).toBe("report.html: denied");
    },
  );
  it("explains a missing opener", async () => {
    const { deps, events } = setup();
    deps.browser = undefined;
    expect(await openOutside("a", remote, deps)).toBe(
      "No opener for ~/report.html",
    );
    expect(events).toEqual([]);
  });
  it("returns the browser error", async () => {
    const { deps } = setup();
    deps.browser = {
      async open() {
        return "opener failed";
      },
    };
    expect(await openOutside("a", remote, deps)).toBe("opener failed");
  });
});
