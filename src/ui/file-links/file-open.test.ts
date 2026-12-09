import { describe, expect, it } from "vitest";
import { fileOpen } from "./file-open.js";

const local = { remote: false, home: "/Users/me", preview: false };

describe("fileOpen", () => {
  it("edits text and source files in the terminal, including unknown and extensionless ones", () => {
    for (const path of [
      "/repo/src/app.ts",
      "/repo/README.md",
      "/repo/data.json",
      "/repo/Makefile",
      "/repo/.env",
      "/repo/notes.weird",
    ])
      expect(fileOpen(path, local)).toEqual({ kind: "editor" });
  });
  it("hands images, video, audio, PDFs and office documents to the OS opener", () => {
    for (const path of [
      "/repo/report.html",
      "/repo/report.htm",
      "/repo/icon.svg",
      "/repo/shot.png",
      "/repo/photo.JPEG",
      "/repo/clip.mp4",
      "/repo/talk.mov",
      "/repo/song.mp3",
      "/repo/spec.pdf",
      "/repo/plan.docx",
      "/repo/sheet.xlsx",
    ])
      expect(fileOpen(path, local)).toEqual({
        kind: "system",
        path,
        fetch: false,
      });
  });
  it("expands a home path for the OS opener", () => {
    expect(fileOpen("~/Desktop/shot.png", local)).toEqual({
      kind: "system",
      path: "/Users/me/Desktop/shot.png",
      fetch: false,
    });
  });
  it("fetches a non-text file from another machine without expanding home", () => {
    expect(fileOpen("~/shot.png", { ...local, remote: true })).toEqual({
      kind: "system",
      path: "~/shot.png",
      fetch: true,
    });
    expect(fileOpen("/repo/app.ts", { ...local, remote: true })).toEqual({
      kind: "editor",
    });
  });
  it("previews markdown and decodable images when a preview can load them, local or remote", () => {
    for (const remote of [false, true]) {
      const where = { ...local, remote, preview: true };
      for (const path of ["/repo/README.md", "~/notes/plan.markdown"])
        expect(fileOpen(path, where)).toEqual({
          kind: "preview",
          view: "markdown",
        });
      for (const path of [
        "/repo/shot.png",
        "/repo/photo.JPG",
        "/repo/photo.jpeg",
        "/repo/art.webp",
        "/repo/anim.gif",
      ])
        expect(fileOpen(path, where)).toEqual({
          kind: "preview",
          view: "image",
        });
      for (const path of ["/repo/old.bmp", "/repo/spec.pdf", "/repo/icon.svg"])
        expect(fileOpen(path, where)).toMatchObject({ kind: "system" });
    }
  });
  it("keeps markdown in the editor and images outside without a preview", () => {
    expect(fileOpen("/repo/README.md", local)).toEqual({ kind: "editor" });
    expect(fileOpen("/repo/shot.png", local)).toEqual({
      kind: "system",
      path: "/repo/shot.png",
      fetch: false,
    });
  });
});
