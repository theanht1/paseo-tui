import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  imageMimeType,
  listLocal,
  localFile,
  pastedImage,
} from "./local-files.js";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "paseo-attach-"));
  await writeFile(join(home, "shot one.PNG"), "png");
  await writeFile(join(home, "notes.txt"), "notes");
  await writeFile(join(home, ".hidden"), "");
  await mkdir(join(home, "docs"));
  await writeFile(join(home, "docs", "plan.md"), "plan");
  await symlink(join(home, "docs"), join(home, "linked"));
});
afterEach(() => rm(home, { recursive: true, force: true }));

it("takes the app's raster images as images and nothing else", () => {
  expect(imageMimeType("/a/B.JPG")).toBe("image/jpeg");
  expect(imageMimeType("a.heic")).toBe("image/heic");
  expect(imageMimeType("a.svg")).toBeNull();
  expect(imageMimeType("png")).toBeNull();
});

describe("pastedImage", () => {
  it("finds the image however a terminal writes the dropped path", () => {
    const path = join(home, "shot one.PNG");
    for (const text of [
      path,
      `${path} `,
      `${path}\n`,
      path.replaceAll(" ", "\\ "),
      `'${path}'`,
      `"${path}"`,
      pathToFileURL(path).href,
      "~/shot one.PNG",
    ])
      expect(pastedImage(text, home), text).toBe(path);
  });
  it("leaves every other text alone", () => {
    for (const text of [
      "",
      "shot one.PNG",
      join(home, "notes.txt"),
      join(home, "docs"),
      join(home, "missing.png"),
      `see ${join(home, "shot one.PNG")}`,
      `${join(home, "shot one.PNG")}\n${join(home, "shot one.PNG")}`,
      "file://[bad",
      "a\0.png",
    ])
      expect(pastedImage(text, home), text).toBeNull();
  });
});

describe("listLocal", () => {
  const names = async (query: string) =>
    (await listLocal(home, query, home)).map(({ name, kind }) => [name, kind]);
  it("lists a directory without its hidden files, following links", async () => {
    expect(await names("")).toEqual([
      ["docs", "directory"],
      ["linked", "directory"],
      ["notes.txt", "file"],
      ["shot one.PNG", "file"],
    ]);
  });
  it("narrows by the last part of the path", async () => {
    expect(await names("not")).toEqual([["notes.txt", "file"]]);
    expect(await names("docs/")).toEqual([["plan.md", "file"]]);
    expect(await names("~/docs/pl")).toEqual([["plan.md", "file"]]);
    expect(await names(".hid")).toEqual([[".hidden", "file"]]);
  });
  it("finds a pasted path as the terminal wrote it", async () => {
    const path = join(home, "shot one.PNG");
    expect(await listLocal("/", path.replaceAll(" ", "\\ "), home)).toEqual([
      { name: "shot one.PNG", kind: "file", path },
    ]);
  });
  it("says when the directory does not exist", async () => {
    await expect(names("nowhere/x")).rejects.toThrow(
      `No such directory: ${join(home, "nowhere")}`,
    );
  });
});

it("sizes files only", () => {
  expect(localFile(join(home, "notes.txt"))).toEqual({ size: 5 });
  expect(localFile(join(home, "docs"))).toBeNull();
  expect(localFile(join(home, "missing"))).toBeNull();
});
