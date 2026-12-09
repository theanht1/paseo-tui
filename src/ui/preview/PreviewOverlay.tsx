import { posix } from "node:path";
import { RGBA, type ScrollBoxRenderable } from "@opentui/core";
import {
  useKeyboard,
  useRenderer,
  useTerminalDimensions,
} from "@opentui/react";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import type { AgentFilesPort } from "../../connection/ports.js";
import { applyScroll } from "../overlays/scroll.js";
import { ImageCacheContext } from "../render/image-cache.js";
import {
  PlaceholderImagesContext,
  type ShownImage,
  usesPlaceholders,
} from "../render/kitty-placeholder.js";
import { Markdown } from "../render/markdown.js";
import { MarkdownAssetsContext } from "../render/markdown-assets.js";
import {
  cellSize,
  fittedCells,
  showPlaceholderImage,
} from "../render/placeholder-image.js";
import {
  foregroundProp,
  scrollbarOptions,
  ThemeContext,
} from "../render/theme.js";
import { useStore } from "../use-store.js";
import {
  createPreview,
  createPreviewKeys,
  type PreviewTarget,
} from "./preview.js";

/** A markdown or image file over the whole window, above the status bar. */
export function PreviewOverlay({
  target,
  files,
  onClose,
  onEdit,
  onOpen,
}: {
  target: PreviewTarget;
  files: AgentFilesPort;
  onClose(): void;
  onEdit(): void;
  onOpen(): void;
}) {
  const { width, height } = useTerminalDimensions();
  const context = useContext(ThemeContext);
  if (!context) throw Error("ThemeContext required");
  const { theme } = context;
  const preview = useMemo(() => createPreview(files, target), [files, target]);
  const keys = useMemo(() => createPreviewKeys(target.view), [target.view]);
  const images = useContext(ImageCacheContext);
  const assets = useMemo(
    () =>
      images && {
        base: posix.dirname(target.link.path),
        load: (path: string) => images.load(target.agentId, path),
      },
    [images, target.agentId, target.link.path],
  );
  useEffect(() => {
    void preview.load();
    return () => preview.close();
  }, [preview]);
  const state = useStore(preview);
  const scroll = useRef<ScrollBoxRenderable>(null);
  useKeyboard((event) => {
    const result = keys.key(event);
    if (result === "pass") return;
    event.preventDefault();
    event.stopPropagation();
    if (result === "close") onClose();
    else if (result === "edit") onEdit();
    else if (result === "open") onOpen();
    else if (typeof result === "object" && scroll.current)
      applyScroll(scroll.current, result);
  });
  return (
    <box
      id="file-preview"
      position="absolute"
      left={0}
      top={0}
      width={width}
      height={height - 1}
      zIndex={15}
      border
      borderColor={foregroundProp(theme.accent)}
      backgroundColor={RGBA.defaultBackground()}
      title={` ${target.link.path} `}
      bottomTitle={` q close${target.view === "markdown" ? " · e edit" : ""} · o open outside · j/k scroll `}
      flexDirection="column"
    >
      {state.status === "loading" ? (
        <text fg={foregroundProp(theme.muted)}>Loading…</text>
      ) : state.status === "failed" ? (
        <text fg={foregroundProp(theme.error)}>{state.message}</text>
      ) : state.status === "markdown" ? (
        <scrollbox
          ref={scroll}
          flexGrow={1}
          scrollX={false}
          scrollbarOptions={scrollbarOptions(theme)}
          horizontalScrollbarOptions={{ visible: false }}
        >
          <MarkdownAssetsContext value={assets}>
            <Markdown text={state.text} />
          </MarkdownAssetsContext>
        </scrollbox>
      ) : (
        <Picture
          bytes={state.bytes}
          cols={width - 2}
          rows={height - 3}
          onError={(error) => preview.drawFailed(error)}
        />
      )}
    </box>
  );
}

/** The image filling the overlay; inside tmux the terminal paints it over placeholder text. */
function Picture({
  bytes,
  cols,
  rows,
  onError,
}: {
  bytes: Uint8Array;
  cols: number;
  rows: number;
  onError(error: unknown): void;
}) {
  const renderer = useRenderer();
  const images = useContext(PlaceholderImagesContext);
  const placeholders =
    images && usesPlaceholders(renderer.capabilities, images.answered)
      ? images
      : null;
  const [shown, setShown] = useState<ShownImage | null>(null);
  const failed = useRef(onError);
  failed.current = onError;
  useEffect(() => {
    if (!placeholders) return;
    try {
      const cell = cellSize(renderer);
      const next = showPlaceholderImage(
        placeholders,
        bytes,
        (source) => fittedCells(source, cell, cols, rows),
        cell,
      );
      setShown(next);
      return next.release;
    } catch (error) {
      failed.current(error);
    }
  }, [placeholders, renderer, bytes, cols, rows]);
  if (!placeholders)
    return <image source={bytes} fit="fit" flexGrow={1} onError={onError} />;
  return (
    <box flexGrow={1} alignItems="center" justifyContent="center">
      {shown ? (
        <text fg={RGBA.fromIndex(shown.colorIndex)} wrapMode="none">
          {shown.text}
        </text>
      ) : null}
    </box>
  );
}
