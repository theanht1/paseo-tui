import { posix } from "node:path";
import type { Block } from "../timeline/blocks.js";
import {
  findPathMentions,
  findUrlMentions,
  isFileUri,
  type PathMention,
  parsePathTarget,
  resolvePath,
} from "./detect.js";

export interface FileLink {
  /** Absolute, or `~/…` for the daemon host's home. */
  path: string;
  line: number | null;
  col: number | null;
  /** The text as it appears in the chat. */
  raw: string;
  /** Tool calls name files explicitly; text mentions still need an existence check. */
  source: "tool" | "text";
}

/** A web link; it opens in the browser of the machine running the TUI. */
export interface UrlLink {
  kind: "url";
  url: string;
  /** The text as it appears on screen (the URL, or a markdown link's label). */
  raw: string;
}
export type ChatLink = (FileLink & { kind: "file" }) | UrlLink;
/** A link found in one line of screen text. */
export interface LinkSpan {
  start: number;
  end: number;
  raw: string;
  link: ChatLink;
}
/** A link found across one or more wrapped screen rows (code-point columns). */
export interface ScreenLinkSpan {
  row: number;
  col: number;
  segments: readonly { row: number; start: number; end: number }[];
  raw: string;
  link: ChatLink;
}

function toolLink(block: Extract<Block, { kind: "tool" }>, cwd: string) {
  const detail = block.call.detail;
  if (
    detail.type !== "read" &&
    detail.type !== "edit" &&
    detail.type !== "write"
  )
    return [];
  return [
    {
      path: resolvePath(detail.filePath, cwd),
      line: detail.type === "read" ? (detail.offset ?? null) : null,
      col: null,
      raw: detail.filePath,
      source: "tool" as const,
    },
  ];
}

const HAS_LINE = /(?:[:#]L?|\bL|\blines?\s+)\d+/i;
const INLINE_CODE = /^(`+)([^`]|[^`][\s\S]*?[^`])\1$/;
const FILE_URI_TAIL = /^\s+\((file:\/\/(?:localhost)?\/[^)\s]+)\)/i;
const PLAIN_FILE_LINK =
  /([^\s'"`()<>[\]{},;|*=]+)\s+\((file:\/\/(?:localhost)?\/[^)\s]+)\)/gi;
const STRUCTURED_LINK =
  /(!?)\[([^\]\n]+)\]\((<[^>\n]+>|[^)\s]+)\)|(?:`([^`\n]+)`|([^\s'"`()<>[\]{},;|*=]+))\s+\((file:\/\/(?:localhost)?\/[^)\s]+)\)/gi;

function formatLocation(
  target: Pick<PathMention, "line" | "col" | "endLine">,
): string {
  if (target.line === null) return "";
  if (target.endLine !== null && target.endLine !== target.line)
    return `:${target.line}-${target.endLine}`;
  if (target.col !== null) return `:${target.line}:${target.col}`;
  return `:${target.line}`;
}

function cleanLinkLabel(rawLabel: string): string {
  const trimmed = rawLabel.trim();
  const code = INLINE_CODE.exec(trimmed);
  return code?.[2]?.trim() ?? trimmed;
}

function displayFileUri(mention: PathMention, cwd: string): string {
  const resolved = resolvePath(mention.path, cwd);
  const relative = posix.relative(cwd, resolved);
  const shown =
    relative && !relative.startsWith("..") && !posix.isAbsolute(relative)
      ? relative
      : resolved;
  return `${shown}${formatLocation(mention)}`;
}

function displayLinkLabel(
  rawLabel: string,
  target: PathMention,
  cwd: string,
): string {
  const label = cleanLinkLabel(rawLabel);
  if (!label) return "";
  if (isFileUri(label)) return displayFileUri(target, cwd);
  const suffix = formatLocation(target);
  if (!suffix || HAS_LINE.test(label)) return label;
  return `${label}${suffix}`;
}

function selfLink(display: string): string | null {
  if (!display || /__|\*\*|[[\]<>]/.test(display)) return null;
  const href = /[\s()]/.test(display) ? `<${display}>` : display;
  return `[${display}](${href})`;
}

function pathMatchesLabel(resolvedPath: string, rawLabel: string): boolean {
  const label = cleanLinkLabel(rawLabel);
  if (!label) return false;
  const [mention] = findPathMentions(label);
  const candidate = mention?.raw === label ? mention.path : label;
  return resolvedPath === candidate || resolvedPath.endsWith(`/${candidate}`);
}

function linkLocation(
  rawLabel: string,
  target: PathMention,
): { line: number | null; col: number | null } {
  if (target.line !== null) return { line: target.line, col: target.col };
  const label = parsePathTarget(cleanLinkLabel(rawLabel));
  return label
    ? { line: label.line, col: label.col }
    : { line: null, col: null };
}

function mentionToLink(mention: PathMention, cwd: string): FileLink {
  return {
    path: resolvePath(mention.path, cwd),
    line: mention.line,
    col: mention.col,
    raw: isFileUri(mention.raw) ? displayFileUri(mention, cwd) : mention.raw,
    source: "text",
  };
}

function extractTextLinks(text: string, cwd: string): FileLink[] {
  const result: FileLink[] = [];
  let at = 0;
  for (const match of text.matchAll(STRUCTURED_LINK)) {
    const start = match.index;
    const end = start + match[0].length;
    if (match[2] !== undefined && match[3] !== undefined) {
      for (const mention of findPathMentions(text.slice(at, start)))
        result.push(mentionToLink(mention, cwd));
      at = end;
      if (match[1] === "!") continue;
      const target = parsePathTarget(match[3]);
      if (!target) continue;
      const raw = displayLinkLabel(match[2], target, cwd);
      if (!raw) continue;
      const { line, col } = linkLocation(match[2], target);
      result.push({
        path: resolvePath(target.path, cwd),
        line,
        col,
        raw,
        source: "text",
      });
      continue;
    }
    const label = match[4] ?? match[5];
    const uri = match[6];
    const target = uri ? parsePathTarget(uri) : null;
    const resolved = target ? resolvePath(target.path, cwd) : null;
    if (!label || !target || !resolved || !pathMatchesLabel(resolved, label))
      continue;
    for (const mention of findPathMentions(text.slice(at, start)))
      result.push(mentionToLink(mention, cwd));
    at = end;
    const raw = displayLinkLabel(label, target, cwd);
    if (raw) {
      const { line, col } = linkLocation(label, target);
      result.push({
        path: resolved,
        line,
        col,
        raw,
        source: "text",
      });
    }
  }
  for (const mention of findPathMentions(text.slice(at)))
    result.push(mentionToLink(mention, cwd));
  return result;
}

/** File mentions in chat order: tool-call file paths and assistant text mentions. */
export function timelineLinks(
  blocks: readonly Block[],
  cwd: string,
): FileLink[] {
  return blocks.flatMap((block): FileLink[] => {
    if (block.kind === "tool") return toolLink(block, cwd);
    if (block.kind !== "assistant") return [];
    return extractTextLinks(block.text, cwd);
  });
}

const MARKDOWN_LINK = /(!?)\[([^\]\n]+)\]\(([^)\s]+)\)/g;
/**
 * Web link targets of markdown links by label: the chat draws `[label](url)` as just
 * `label`, so a label on screen still leads to its URL.
 */
export function markdownUrlLabels(
  blocks: readonly Block[],
): ReadonlyMap<string, string> {
  const labels = new Map<string, string>();
  for (const block of blocks) {
    const text =
      block.kind === "assistant" || block.kind === "plan" ? block.text : null;
    if (!text) continue;
    for (const match of text.matchAll(MARKDOWN_LINK)) {
      if (match[1] === "!") continue;
      const label = match[2]?.trim();
      const target = match[3] ?? "";
      const [url] = findUrlMentions(target);
      if (label && url?.raw === target) labels.set(label, url.url);
    }
  }
  return labels;
}
const WORD = /[\p{L}\p{N}_]/u;
function labelSpans(text: string, labels: ReadonlyMap<string, string>) {
  const spans: LinkSpan[] = [];
  for (const [label, url] of labels) {
    for (
      let start = text.indexOf(label);
      start >= 0;
      start = text.indexOf(label, start + 1)
    ) {
      const end = start + label.length;
      const before = text[start - 1];
      const after = text[end];
      if ((before && WORD.test(before)) || (after && WORD.test(after)))
        continue;
      spans.push({
        start,
        end,
        raw: label,
        link: { kind: "url", url, raw: label },
      });
    }
  }
  return spans;
}

function fileLabelBoundary(text: string, start: number, end: number): boolean {
  const before = text[start - 1];
  if (
    before &&
    (WORD.test(before) || before === "/" || before === "~" || before === ".")
  )
    return false;
  const after = text[end];
  if (!after) return true;
  if (WORD.test(after) || after === "/") return false;
  const next = text[end + 1];
  if (after === "." && next && WORD.test(next)) return false;
  if ((after === ":" || after === "-") && next && /\d/.test(next)) return false;
  if (after === "#" && /^L\d/.test(text.slice(end + 1))) return false;
  return true;
}

function fileLabelSpans(
  text: string,
  labels: readonly (readonly [string, FileLink])[],
): LinkSpan[] {
  const spans: LinkSpan[] = [];
  for (const [label, link] of labels) {
    for (
      let start = text.indexOf(label);
      start >= 0;
      start = text.indexOf(label, start + 1)
    ) {
      const end = start + label.length;
      if (!fileLabelBoundary(text, start, end)) continue;
      spans.push({
        start,
        end,
        raw: label,
        link: { kind: "file", ...link },
      });
    }
  }
  return spans;
}

function inlineFileLinkSpans(
  text: string,
  cwd: string,
  isFile: (path: string) => boolean,
): LinkSpan[] {
  const spans: LinkSpan[] = [];
  for (const match of text.matchAll(STRUCTURED_LINK)) {
    const start = match.index;
    const end = start + match[0].length;
    if (match[2] !== undefined && match[3] !== undefined) {
      if (match[1] === "!") continue;
      const target = parsePathTarget(match[3]);
      if (!target) continue;
      const path = resolvePath(target.path, cwd);
      if (!isFile(path)) continue;
      const raw = displayLinkLabel(match[2], target, cwd);
      if (!raw) continue;
      const { line, col } = linkLocation(match[2], target);
      spans.push({
        start,
        end,
        raw,
        link: {
          kind: "file",
          path,
          line,
          col,
          raw,
          source: "text",
        },
      });
      continue;
    }
    const label = match[4] ?? match[5];
    const uri = match[6];
    const target = uri ? parsePathTarget(uri) : null;
    const path = target ? resolvePath(target.path, cwd) : null;
    if (!label || !target || !path || !pathMatchesLabel(path, label)) continue;
    if (!isFile(path)) continue;
    const raw = displayLinkLabel(label, target, cwd);
    if (!raw) continue;
    const { line, col } = linkLocation(label, target);
    spans.push({
      start,
      end,
      raw,
      link: {
        kind: "file",
        path,
        line,
        col,
        raw,
        source: "text",
      },
    });
  }
  return spans;
}

/** Existing files, most recent mention first, once per path and line. */
export function chatFiles(
  links: readonly FileLink[],
  exists: (link: FileLink) => boolean,
): FileLink[] {
  const seen = new Set<string>();
  const result: FileLink[] = [];
  for (const link of [...links].reverse()) {
    const key = `${link.path}\0${link.line ?? ""}`;
    if (seen.has(key) || !exists(link)) continue;
    seen.add(key);
    result.push(link);
  }
  return result;
}

const PROTECTED =
  /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|(!?)\[([^\]\n]*)\]\((<[^>\n]+>|[^)\s]*)\)|<([^>\s]+)>/g;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;

function linkifyMentions(
  text: string,
  cwd: string,
  isFile: (path: string) => boolean,
) {
  let result = "";
  let at = 0;
  for (const mention of findPathMentions(text)) {
    const resolved = resolvePath(mention.path, cwd);
    if (!isFile(resolved)) continue;
    const display = isFileUri(mention.raw)
      ? displayFileUri(mention, cwd)
      : mention.raw;
    const link = selfLink(display);
    if (!link) continue;
    result += `${text.slice(at, mention.start)}${link}`;
    at = mention.end;
  }
  return result + text.slice(at);
}

function linkifyPlain(
  text: string,
  cwd: string,
  isFile: (path: string) => boolean,
) {
  let result = "";
  let at = 0;
  for (const match of text.matchAll(PLAIN_FILE_LINK)) {
    const label = match[1];
    const uri = match[2];
    const target = uri ? parsePathTarget(uri) : null;
    const resolved = target ? resolvePath(target.path, cwd) : null;
    if (
      !label ||
      !target ||
      !resolved ||
      !pathMatchesLabel(resolved, label) ||
      !isFile(resolved)
    )
      continue;
    const link = selfLink(displayLinkLabel(label, target, cwd));
    if (!link) continue;
    result += `${linkifyMentions(text.slice(at, match.index), cwd, isFile)}${link}`;
    at = match.index + match[0].length;
  }
  return result + linkifyMentions(text.slice(at), cwd, isFile);
}

function linkifyLine(
  line: string,
  cwd: string,
  isFile: (path: string) => boolean,
) {
  let result = "";
  let at = 0;
  for (const match of line.matchAll(PROTECTED)) {
    if (match.index < at) continue;
    result += linkifyPlain(line.slice(at, match.index), cwd, isFile);
    let nextAt = match.index + match[0].length;
    const code = match[1] ? match[2]?.trim() : undefined;
    if (code !== undefined) {
      const tail = FILE_URI_TAIL.exec(line.slice(nextAt));
      const tailTarget = tail?.[1] ? parsePathTarget(tail[1]) : null;
      const tailResolved = tailTarget
        ? resolvePath(tailTarget.path, cwd)
        : null;
      const tailLink =
        tail &&
        tailTarget &&
        tailResolved &&
        pathMatchesLabel(tailResolved, code) &&
        isFile(tailResolved)
          ? selfLink(displayLinkLabel(code, tailTarget, cwd))
          : null;
      if (tail && tailLink) {
        result += tailLink;
        nextAt += tail[0].length;
      } else {
        const [only] = findPathMentions(code);
        const display =
          only?.raw === code && isFile(resolvePath(only.path, cwd))
            ? isFileUri(code)
              ? displayFileUri(only, cwd)
              : code
            : null;
        result += (display ? selfLink(display) : null) ?? match[0];
      }
    } else if (match[4] !== undefined && match[5] !== undefined) {
      const target = match[3] === "!" ? null : parsePathTarget(match[5]);
      const resolved = target ? resolvePath(target.path, cwd) : null;
      const link =
        target && resolved && isFile(resolved)
          ? selfLink(displayLinkLabel(match[4], target, cwd))
          : null;
      result += link ?? match[0];
    } else if (match[6] !== undefined && isFileUri(match[6])) {
      const target = parsePathTarget(match[6]);
      const link =
        target && isFile(resolvePath(target.path, cwd))
          ? selfLink(displayFileUri(target, cwd))
          : null;
      result += link ?? match[0];
    } else {
      result += match[0];
    }
    at = nextAt;
  }
  return result + linkifyPlain(line.slice(at), cwd, isFile);
}

/**
 * Rewrites existing file mentions as self-labelled markdown links (`[p](p)`), which the
 * renderer shows as just `p` in the link style. Fenced code, links and URLs are untouched.
 */
export function linkifyMarkdown(
  text: string,
  cwd: string,
  isFile: (path: string) => boolean,
): string {
  let fence: string | null = null;
  return text
    .split("\n")
    .map((line) => {
      const marker = FENCE.exec(line)?.[1];
      if (fence) {
        if (marker && marker[0] === fence[0] && marker.length >= fence.length)
          fence = null;
        return line;
      }
      if (marker) {
        fence = marker;
        return line;
      }
      return linkifyLine(line, cwd, isFile);
    })
    .join("\n");
}

interface RowSlice {
  row: number;
  raw: string;
  chars: readonly string[];
  start: number;
  end: number;
  content: string;
  trailingSpaces: number;
  listStart: boolean;
}

const LIST_START = /^(?:[-*•●▪]\s|\d+[.)]\s)/;
const TIGHT_BREAK_CHAR = /[/:#?&=_%+~.]$/;
const URL_CONT_TOKEN = /[/.?&=_%#\-+\d]/;

function sliceRow(raw: string, row: number): RowSlice {
  const chars = Array.from(raw);
  let end = chars.length;
  while (end > 0 && chars[end - 1] === " ") end--;
  let start = chars[0] === "▌" ? 1 : 0;
  while (start < end && chars[start] === " ") start++;
  if (chars[start] === "│" && chars[start + 1] === " ") {
    start += 2;
    while (start < end && chars[start] === " ") start++;
  }
  const content = start < end ? chars.slice(start, end).join("") : "";
  return {
    row,
    raw,
    chars,
    start,
    end,
    content,
    trailingSpaces: chars.length - end,
    listStart: LIST_START.test(content),
  };
}

function canTightJoin(prev: RowSlice, curr: RowSlice): boolean {
  if (curr.listStart) return false;
  if (prev.trailingSpaces === 0) return true;
  return TIGHT_BREAK_CHAR.test(prev.content) || /\S-$/.test(prev.content);
}

function urlTightBreakAllowed(prev: RowSlice, curr: RowSlice): boolean {
  if (prev.trailingSpaces === 0) return true;
  if (!prev.content.endsWith("/")) return true;
  const firstToken = curr.content.split(/\s/, 1)[0] ?? "";
  return URL_CONT_TOKEN.test(firstToken);
}

function segmentsFromMap(
  map: readonly ({ row: number; col: number } | null)[],
  start: number,
  end: number,
): { row: number; start: number; end: number }[] {
  const segments: { row: number; start: number; end: number }[] = [];
  for (let i = start; i < end; i++) {
    const pos = map[i];
    if (!pos) continue;
    const last = segments.at(-1);
    if (last && last.row === pos.row) {
      if (pos.col >= last.end) last.end = pos.col + 1;
    } else {
      segments.push({ row: pos.row, start: pos.col, end: pos.col + 1 });
    }
  }
  return segments;
}

function spansOverlap(a: ScreenLinkSpan, b: ScreenLinkSpan): boolean {
  return a.segments.some((sa) =>
    b.segments.some(
      (sb) => sa.row === sb.row && sa.start < sb.end && sb.start < sa.end,
    ),
  );
}

/** Decides which mentions are links: tool-call paths, plus mentions `exists` confirms. */
export function fileResolver(
  links: readonly FileLink[],
  cwd: string,
  exists: (path: string) => boolean,
  urlLabels: ReadonlyMap<string, string> = new Map(),
) {
  const trusted = new Set(
    links.filter((link) => link.source === "tool").map((link) => link.path),
  );
  function isFile(path: string) {
    return trusted.has(path) || exists(path);
  }
  const fileLabels = new Map<string, FileLink>();
  for (const link of links) {
    if (link.source !== "text" || !isFile(link.path)) continue;
    const [direct] = findPathMentions(link.raw);
    const directMatch =
      direct?.raw === link.raw &&
      resolvePath(direct.path, cwd) === link.path &&
      direct.line === link.line &&
      direct.col === link.col;
    if (!directMatch) fileLabels.set(link.raw, link);
  }
  const sortedFileLabels = [...fileLabels.entries()].sort(
    ([a], [b]) => b.length - a.length,
  );
  function resolve(mention: PathMention): FileLink | null {
    const path = resolvePath(mention.path, cwd);
    return isFile(path)
      ? {
          path,
          line: mention.line,
          col: mention.col,
          raw: mention.raw,
          source: "text",
        }
      : null;
  }
  /** Links in one line of screen text, in order: URLs, inline file links, labels, then files. */
  function linksIn(text: string): LinkSpan[] {
    const spans: LinkSpan[] = findUrlMentions(text).map((mention) => ({
      start: mention.start,
      end: mention.end,
      raw: mention.raw,
      link: { kind: "url", url: mention.url, raw: mention.raw },
    }));
    const free = (span: { start: number; end: number }) =>
      spans.every(
        (taken) => span.end <= taken.start || span.start >= taken.end,
      );
    for (const span of inlineFileLinkSpans(text, cwd, isFile))
      if (free(span)) spans.push(span);
    for (const span of labelSpans(text, urlLabels))
      if (free(span)) spans.push(span);
    for (const span of fileLabelSpans(text, sortedFileLabels))
      if (free(span)) spans.push(span);
    for (const mention of findPathMentions(text)) {
      const file = free(mention) ? resolve(mention) : null;
      if (file)
        spans.push({
          start: mention.start,
          end: mention.end,
          raw: mention.raw,
          link: { kind: "file", ...file },
        });
    }
    return spans.sort((a, b) => a.start - b.start);
  }
  /** Links across wrapped screen rows: finds links spanning multiple rows as well as single-row links. */
  function linksInRows(rows: readonly string[]): ScreenLinkSpan[] {
    const slices = rows.map((raw, row) => sliceRow(raw, row));
    const accepted: ScreenLinkSpan[] = [];
    const addIfFree = (candidate: ScreenLinkSpan) => {
      if (accepted.every((existing) => !spansOverlap(existing, candidate)))
        accepted.push(candidate);
    };
    const scanRun = (run: readonly RowSlice[], mode: "tight" | "space") => {
      if (run.length < 2) return;
      let joined = "";
      const map: ({ row: number; col: number } | null)[] = [];
      for (const [index, slice] of run.entries()) {
        if (index > 0) {
          const prev = run[index - 1];
          if (!(mode === "tight" && prev && canTightJoin(prev, slice))) {
            joined += " ";
            map.push(null);
          }
        }
        for (let col = slice.start; col < slice.end; col++) {
          const ch = slice.chars[col] ?? "";
          joined += ch;
          for (let u = 0; u < ch.length; u++) map.push({ row: slice.row, col });
        }
      }
      for (const span of linksIn(joined)) {
        const segments = segmentsFromMap(map, span.start, span.end);
        const first = segments[0];
        if (!first || segments.length < 2) continue;
        if (mode === "tight" && span.link.kind === "url") {
          let allowed = true;
          for (let i = 0; i < segments.length - 1; i++) {
            const left = slices[segments[i]?.row ?? -1];
            const right = slices[segments[i + 1]?.row ?? -1];
            if (!left || !right || !urlTightBreakAllowed(left, right)) {
              allowed = false;
              break;
            }
          }
          if (!allowed) continue;
        }
        addIfFree({
          row: first.row,
          col: first.start,
          segments,
          raw: span.raw,
          link: span.link,
        });
      }
    };
    let runStart = 0;
    while (runStart < slices.length) {
      if (!slices[runStart]?.content) {
        runStart++;
        continue;
      }
      let runEnd = runStart + 1;
      while (runEnd < slices.length && slices[runEnd]?.content) runEnd++;
      const run = slices.slice(runStart, runEnd);
      scanRun(run, "tight");
      scanRun(run, "space");
      runStart = runEnd;
    }
    for (const slice of slices) {
      if (!slice.content) continue;
      for (const span of linksIn(slice.raw)) {
        const start = Array.from(slice.raw.slice(0, span.start)).length;
        const end = Array.from(slice.raw.slice(0, span.end)).length;
        addIfFree({
          row: slice.row,
          col: start,
          segments: [{ row: slice.row, start, end }],
          raw: span.raw,
          link: span.link,
        });
      }
    }
    return accepted.sort((a, b) => a.row - b.row || a.col - b.col);
  }
  return {
    isFile,
    resolve,
    linksIn,
    linksInRows,
    /** The link drawn at column `col` of a screen line. */
    resolveAt(line: string, col: number): ChatLink | null {
      return (
        linksIn(line).find((span) => col >= span.start && col < span.end)
          ?.link ?? null
      );
    },
    /** The link drawn at `(row, col)` across wrapped screen rows (code-point column). */
    resolveInRows(
      rows: readonly string[],
      row: number,
      col: number,
    ): ChatLink | null {
      return (
        linksInRows(rows).find((span) =>
          span.segments.some(
            (seg) => seg.row === row && col >= seg.start && col < seg.end,
          ),
        )?.link ?? null
      );
    },
    files: () => chatFiles(links, (link) => isFile(link.path)),
  };
}
export type FileResolver = ReturnType<typeof fileResolver>;
