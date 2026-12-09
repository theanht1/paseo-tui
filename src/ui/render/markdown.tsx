import { posix } from "node:path";
import {
  BoxRenderable,
  type CliRenderer,
  fg,
  ImageRenderable,
  type MarkdownOptions,
  RGBA,
  StyledText,
  type TextChunk,
  TextRenderable,
} from "@opentui/core";
import { useRenderer } from "@opentui/react";
import { useContext, useMemo } from "react";
import { resolvePath } from "../file-links/detect.js";
import { highlightChunks } from "./code.js";
import { isClosedFence, mermaidText } from "./diagram.js";
import {
  type PlaceholderImages,
  PlaceholderImagesContext,
  usesPlaceholders,
} from "./kitty-placeholder.js";
import {
  inlineImageSize,
  loneImage,
  MarkdownAssetsContext,
} from "./markdown-assets.js";
import { cellSize, showPlaceholderImage } from "./placeholder-image.js";
import {
  backgroundProp,
  foregroundProp,
  type Theme,
  ThemeContext,
} from "./theme.js";

export function buildCodeBlock(
  renderer: CliRenderer,
  token: { text: string; lang?: string },
  theme: Theme,
): BoxRenderable {
  const box = new BoxRenderable(renderer, {
    flexDirection: "column",
    backgroundColor: backgroundProp(theme.codeBg),
    paddingX: 1,
  });
  if (token.lang)
    box.add(
      new TextRenderable(renderer, {
        content: token.lang,
        fg: foregroundProp(theme.faint),
      }),
    );
  const chunks: TextChunk[] = [];
  for (const [index, line] of highlightChunks(
    token.text,
    token.lang ?? "",
    theme,
  ).entries()) {
    if (index) chunks.push({ __isChunk: true, text: "\n" });
    for (const chunk of line)
      chunks.push(
        chunk.fg
          ? fg(chunk.fg)(chunk.text)
          : { __isChunk: true, text: chunk.text },
      );
  }
  box.add(
    new TextRenderable(renderer, {
      content: new StyledText(chunks),
      fg: foregroundProp(theme.fg),
    }),
  );
  return box;
}

function buildDiagramBlock(
  renderer: CliRenderer,
  text: string,
  theme: Theme,
): BoxRenderable {
  const box = new BoxRenderable(renderer, {
    flexDirection: "column",
    backgroundColor: backgroundProp(theme.codeBg),
    paddingX: 1,
  });
  box.add(
    new TextRenderable(renderer, {
      content: "mermaid",
      fg: foregroundProp(theme.faint),
    }),
  );
  box.add(
    new TextRenderable(renderer, {
      content: text,
      fg: foregroundProp(theme.fg),
      wrapMode: "none",
    }),
  );
  return box;
}

/** Largest inline image, in cells. */
const INLINE_IMAGE_COLS = 80;
const INLINE_IMAGE_ROWS = 24;

/** A placeholder line that becomes the image once its bytes load and decode. */
function buildImageBlock(
  renderer: CliRenderer,
  image: {
    path: string;
    alt: string;
    load(path: string): Promise<Uint8Array>;
  },
  theme: Theme,
  placeholders: PlaceholderImages | null,
): BoxRenderable {
  const name = image.alt || posix.basename(image.path);
  const box = new BoxRenderable(renderer, { flexDirection: "column" });
  const placeholder = new TextRenderable(renderer, {
    content: `[image: ${name}]`,
    fg: foregroundProp(theme.faint),
  });
  const unavailable = () => {
    if (!placeholder.isDestroyed)
      placeholder.content = `[image unavailable: ${name}]`;
  };
  const inlineSize = (source: { width: number; height: number }) =>
    inlineImageSize(
      source,
      cellSize(renderer),
      INLINE_IMAGE_COLS,
      INLINE_IMAGE_ROWS,
    );
  const picture = new ImageRenderable(renderer, {
    fit: "fit",
    visible: false,
    maxWidth: "100%",
    onLoad: (native) => {
      const size = inlineSize(native);
      picture.width = size.width;
      picture.height = size.height;
      picture.visible = true;
      placeholder.visible = false;
    },
    onError: unavailable,
  });
  box.add(placeholder);
  box.add(picture);
  image.load(image.path).then((bytes) => {
    if (box.isDestroyed) return;
    if (
      !placeholders ||
      !usesPlaceholders(renderer.capabilities, placeholders.answered)
    ) {
      picture.source = bytes;
      return;
    }
    // Inside tmux the terminal paints the image over placeholder text.
    try {
      const shown = showPlaceholderImage(
        placeholders,
        bytes,
        inlineSize,
        cellSize(renderer),
      );
      box.once("destroyed", shown.release);
      box.add(
        new TextRenderable(renderer, {
          content: shown.text,
          fg: RGBA.fromIndex(shown.colorIndex),
          wrapMode: "none",
        }),
      );
      placeholder.visible = false;
    } catch {
      unavailable();
    }
  }, unavailable);
  return box;
}

export interface MarkdownProps {
  text: string;
  streaming?: boolean;
  dim?: boolean;
}
export function Markdown({
  text,
  streaming = false,
  dim = false,
}: MarkdownProps) {
  const renderer = useRenderer();
  const context = useContext(ThemeContext);
  if (!context) throw new Error("Markdown requires ThemeContext");
  const { theme, syntaxStyle } = context;
  const assets = useContext(MarkdownAssetsContext);
  const placeholders = useContext(PlaceholderImagesContext);
  const renderNode = useMemo<MarkdownOptions["renderNode"]>(
    () => (token) => {
      const image = assets ? loneImage(token) : null;
      if (assets && image)
        return buildImageBlock(
          renderer,
          {
            path: resolvePath(image.path, assets.base),
            alt: image.alt,
            load: assets.load,
          },
          theme,
          placeholders,
        );
      if (
        token.type !== "code" ||
        !("text" in token) ||
        typeof token.text !== "string"
      )
        return null;
      const lang =
        "lang" in token && typeof token.lang === "string"
          ? token.lang
          : undefined;
      if (
        lang?.split(/\s+/)[0]?.toLowerCase() === "mermaid" &&
        isClosedFence(token.raw)
      ) {
        const diagram = mermaidText(token.text);
        if (diagram !== null)
          return buildDiagramBlock(renderer, diagram, theme);
      }
      return buildCodeBlock(renderer, { text: token.text, lang }, theme);
    },
    [renderer, theme, assets, placeholders],
  );
  return (
    <markdown
      content={text}
      syntaxStyle={syntaxStyle}
      streaming={streaming}
      conceal
      renderNode={renderNode}
      fg={foregroundProp(dim ? theme.muted : theme.fg)}
    />
  );
}
