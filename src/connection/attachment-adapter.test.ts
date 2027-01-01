import { expect, test } from "vitest";
import {
  type AttachmentDaemon,
  createAttachmentAdapter,
} from "./attachment-adapter.js";

const MB = 1024 * 1024;
const ALL = { uploadedImageAttachments: true, forgeSearch: true };
type Uploaded = Awaited<ReturnType<AttachmentDaemon["uploadFile"]>>;
type Found = Awaited<ReturnType<AttachmentDaemon["searchForge"]>>;

class FakeDaemon implements AttachmentDaemon {
  isRelayed = false;
  uploaded: Uploaded = {
    requestId: "r",
    file: {
      type: "uploaded_file",
      id: "up",
      fileName: "a.png",
      mimeType: "image/png",
      size: 3,
      path: "/uploads/up/a.png",
    },
    error: null,
  };
  found: Found = { requestId: "r", items: [], error: null };
  searches: unknown[] = [];
  constructor(
    private features: {
      uploadedImageAttachments?: boolean;
      forgeSearch?: boolean;
    } = ALL,
  ) {}
  getLastServerInfoMessage() {
    return { features: this.features };
  }
  async uploadFile() {
    return this.uploaded;
  }
  async searchForge(options: unknown) {
    this.searches.push(options);
    return this.found;
  }
}
const IMAGE = {
  fileName: "a.png",
  mimeType: "image/png",
  bytes: new Uint8Array([1, 2, 3]),
  image: true,
};

test("limits images everywhere, and other files only over a relay", () => {
  const daemon = new FakeDaemon();
  const port = createAttachmentAdapter(daemon);
  const big = { fileName: "big", size: 50 * MB + 1 };
  expect(port.refusal({ ...big, image: false })).toBeNull();
  expect(port.refusal({ ...big, image: true })).toContain("max 50MB");
  expect(port.refusal({ ...big, size: 50 * MB, image: true })).toBeNull();
  daemon.isRelayed = true;
  expect(port.refusal({ ...big, image: false })).toContain("relay");
});

test("an older host takes files but neither images nor searches", async () => {
  const port = createAttachmentAdapter(new FakeDaemon({}));
  expect(port.refusal({ fileName: "a", size: 1, image: false })).toBeNull();
  expect(port.refusal({ fileName: "a", size: 1, image: true })).toContain(
    "Update the Paseo daemon",
  );
  await expect(port.searchForge("/repo", "x")).rejects.toThrow(
    "Update the Paseo daemon",
  );
});

test("marks uploaded images, and rejects when the host reports an error", async () => {
  const daemon = new FakeDaemon();
  const port = createAttachmentAdapter(daemon);
  expect(await port.upload(IMAGE)).toMatchObject({ id: "up", role: "image" });
  expect(await port.upload({ ...IMAGE, image: false })).not.toHaveProperty(
    "role",
  );
  daemon.uploaded = { requestId: "r", file: null, error: "disk full" };
  await expect(port.upload(IMAGE)).rejects.toThrow("disk full");
});

test("searches the checkout's forge, skipping items it cannot read", async () => {
  const daemon = new FakeDaemon();
  const item = {
    kind: "issue",
    number: 3,
    title: "Crash",
    url: "https://example.com/3",
    state: "open",
    body: null,
    labels: [],
  };
  daemon.found = {
    requestId: "r",
    items: [{ kind: "epic" }, item],
    authState: "authenticated",
    error: null,
  };
  const port = createAttachmentAdapter(daemon);
  expect(await port.searchForge("/repo", " crash ")).toEqual([item]);
  expect(daemon.searches).toEqual([
    { cwd: "/repo", query: "crash", limit: 20 },
  ]);
});

test("says why a search could not find anything", async () => {
  const daemon = new FakeDaemon();
  const port = createAttachmentAdapter(daemon);
  for (const [authState, message] of [
    ["unauthenticated", "not signed in"],
    ["cli_missing", "command line tool"],
    ["no_remote", "no GitHub repository"],
  ]) {
    daemon.found = { requestId: "r", items: [], authState, error: null };
    await expect(port.searchForge("/repo", "")).rejects.toThrow(message);
  }
  daemon.found = {
    requestId: "r",
    items: [],
    authState: "authenticated",
    error: null,
  };
  expect(await port.searchForge("/repo", "")).toEqual([]);
  daemon.found = { requestId: "r", items: [], error: "rate limited" };
  await expect(port.searchForge("/repo", "")).rejects.toThrow("rate limited");
});
