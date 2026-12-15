import { expect, it } from "vitest";
import { createPathVerifier } from "./verify.js";

function fakeDirectories(
  tree: Record<string, Record<string, "file" | "directory">>,
) {
  const listed: string[] = [];
  return {
    listed,
    port: {
      async list(directory: string) {
        listed.push(directory);
        const entries = tree[directory];
        if (!entries) throw Error("ENOENT");
        return Object.entries(entries).map(([name, kind]) => ({ name, kind }));
      },
    },
  };
}

it("checks existence through one cached listing per directory", async () => {
  const { listed, port } = fakeDirectories({
    "/repo/src": { "a.ts": "file", "b.ts": "file", lib: "directory" },
  });
  const verifier = createPathVerifier(port);
  let notified = 0;
  verifier.subscribe(() => notified++);
  expect(verifier.status("/repo/src/a.ts")).toBe("pending");
  verifier.request("agent", [
    "/repo/src/a.ts",
    "/repo/src/b.ts",
    "/repo/src/lib",
    "/repo/src/c.ts",
  ]);
  verifier.request("agent", ["/repo/src/a.ts"]);
  await verifier.settled();
  expect(listed).toEqual(["/repo/src"]);
  expect(verifier.status("/repo/src/a.ts")).toBe("file");
  expect(verifier.status("/repo/src/lib")).toBe("missing");
  expect(verifier.status("/repo/src/c.ts")).toBe("missing");
  expect(notified).toBeGreaterThan(0);
  verifier.request("agent", ["/repo/src/b.ts"]);
  await verifier.settled();
  expect(listed).toEqual(["/repo/src"]);
});

it("treats an unreadable directory as missing and keeps ~ paths for the daemon to expand", async () => {
  const { listed, port } = fakeDirectories({
    "~/notes": { "todo.md": "file" },
  });
  const verifier = createPathVerifier(port);
  verifier.request("agent", ["/nope/x.ts", "~/notes/todo.md"]);
  await verifier.settled();
  expect(listed.sort()).toEqual(["/nope", "~/notes"]);
  expect(verifier.status("/nope/x.ts")).toBe("missing");
  expect(verifier.status("~/notes/todo.md")).toBe("file");
});

it("lists a directory again when a missing file is mentioned again", async () => {
  const tree: Record<string, Record<string, "file" | "directory">> = {
    "/repo/out": {},
  };
  const { listed, port } = fakeDirectories(tree);
  const verifier = createPathVerifier(port);
  verifier.request("agent", ["/repo/out/report.csv"]);
  await verifier.settled();
  expect(verifier.status("/repo/out/report.csv")).toBe("missing");
  tree["/repo/out"] = { "report.csv": "file" };
  verifier.request("agent", ["/repo/out/report.csv"]);
  await verifier.settled();
  expect(listed).toEqual(["/repo/out"]);
  verifier.request("agent", ["/repo/out/report.csv", "/repo/out/report.csv"]);
  await verifier.settled();
  expect(listed).toEqual(["/repo/out", "/repo/out"]);
  expect(verifier.status("/repo/out/report.csv")).toBe("file");
});

it("retries a directory that could not be listed when a path in it is mentioned again", async () => {
  const tree: Record<string, Record<string, "file" | "directory">> = {};
  const { port } = fakeDirectories(tree);
  const verifier = createPathVerifier(port);
  verifier.request("agent", ["/repo/new/a.ts"]);
  await verifier.settled();
  expect(verifier.status("/repo/new/a.ts")).toBe("missing");
  tree["/repo/new"] = { "a.ts": "file" };
  verifier.request("agent", ["/repo/new/a.ts", "/repo/new/a.ts"]);
  await verifier.settled();
  expect(verifier.status("/repo/new/a.ts")).toBe("file");
});

it("counts mentions per agent so timelines sharing the verifier do not re-list each other", async () => {
  const { listed, port } = fakeDirectories({ "/repo": {} });
  const verifier = createPathVerifier(port);
  verifier.request("first", ["/repo/gone.ts"]);
  await verifier.settled();
  verifier.request("second", ["/repo/other.ts"]);
  await verifier.settled();
  verifier.request("first", ["/repo/gone.ts"]);
  verifier.request("second", ["/repo/other.ts"]);
  await verifier.settled();
  expect(listed).toEqual(["/repo", "/repo"]);
});

it("keeps confirmed files while their directory is listed again", async () => {
  const tree: Record<string, Record<string, "file" | "directory">> = {
    "/repo": { "a.ts": "file" },
  };
  const { port } = fakeDirectories(tree);
  const verifier = createPathVerifier(port);
  verifier.request("agent", ["/repo/a.ts"]);
  await verifier.settled();
  tree["/repo"] = { "a.ts": "file", "b.ts": "file" };
  verifier.request("agent", ["/repo/a.ts", "/repo/b.ts"]);
  expect(verifier.status("/repo/a.ts")).toBe("file");
  await verifier.settled();
  expect(verifier.status("/repo/b.ts")).toBe("file");
});
