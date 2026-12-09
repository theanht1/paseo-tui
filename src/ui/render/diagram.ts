import { renderMermaidASCII } from "beautiful-mermaid";

/** True when a fenced block's last line closes the fence that opened it. */
export function isClosedFence(raw: string): boolean {
  const lines = raw.trimEnd().split("\n");
  const open = /^ {0,3}(`{3,}|~{3,})/.exec(lines[0] ?? "")?.[1];
  const close = lines.at(-1)?.trim() ?? "";
  return (
    open !== undefined &&
    lines.length > 1 &&
    close.length >= open.length &&
    close === open[0]?.repeat(close.length)
  );
}

/** Text diagram, or null for unsupported or invalid Mermaid source. */
export function mermaidText(source: string): string | null {
  try {
    const lines = renderMermaidASCII(source, { colorMode: "none" })
      .split("\n")
      .map((line) => line.trimEnd());
    while (lines.at(-1) === "") lines.pop();
    return lines.length ? lines.join("\n") : null;
  } catch {
    return null;
  }
}
