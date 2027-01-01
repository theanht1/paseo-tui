import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import stringWidth from "fast-string-width";
import type {
  AgentAttachment,
  AgentAttachmentsPort,
  ForgeSearchItem,
  MessageExtras,
  UploadFile,
} from "../../connection/ports.js";
import { createEmitter } from "../../state/emitter.js";
import type { ExternalStore } from "../use-store.js";
import type { ClipboardImages } from "./clipboard-image.js";
import { describeAttachment, formatSize } from "./labels.js";
import { imageMimeType, localFile } from "./local-files.js";

export type PromptAttachment =
  /** A file of this machine, uploaded when the prompt is sent. */
  | ({ kind: "local" } & UploadFile)
  /** What the host can take as it is: an issue or PR, or anything back from its queue. */
  | { kind: "host"; attachment: AgentAttachment };
export interface AttachmentsSnapshot {
  items: readonly PromptAttachment[];
  /** How many are still being read. */
  attaching: number;
  /** Their files are on the way to the host. */
  uploading: boolean;
}
/** The attachments of one agent's unsent prompt. Attaching resolves to why it failed, or null. */
export interface AgentAttachments extends ExternalStore<AttachmentsSnapshot> {
  attachFile(path: string): Promise<string | null>;
  attachClipboard(): Promise<string | null>;
  /** False when the prompt has it already. */
  attachForge(item: ForgeSearchItem): boolean;
  searchForge(cwd: string, query: string): Promise<ForgeSearchItem[]>;
  /** Puts back what a message taken off the host's queue carried. */
  restore(attachments: readonly AgentAttachment[]): void;
  /** Uploads the files among `items`. They stay attached until removed. */
  prepare(items: readonly PromptAttachment[]): Promise<MessageExtras>;
  remove(items: readonly PromptAttachment[]): void;
  /** False when there was nothing to remove. */
  removeLast(): boolean;
}
/** Attachments per agent, surviving the pane that shows them; kept for the session. */
export interface PromptAttachments {
  forAgent(agentId: string): AgentAttachments;
  /** Timeline labels of what a message sent from here carried, apart from images: the host lists those. */
  sent(messageId: string): readonly string[];
}

const EMPTY: AttachmentsSnapshot = {
  items: [],
  attaching: 0,
  uploading: false,
};
const NO_LABELS: readonly string[] = [];
const NO_IMAGE = "No image in the clipboard";
function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
/** The issue or PR as the Paseo app sends it. */
function forgeAttachment(item: ForgeSearchItem): AgentAttachment {
  const common = {
    forge: item.forge ?? "github",
    number: item.number,
    title: item.title,
    url: item.url,
    ...(item.body ? { body: item.body } : {}),
    ...(item.projectPath ? { projectPath: item.projectPath } : {}),
  };
  return item.kind === "issue"
    ? {
        type: "forge_issue",
        mimeType: "application/paseo-forge-issue",
        ...common,
      }
    : {
        type: "forge_change_request",
        mimeType: "application/paseo-forge-change-request",
        ...common,
        ...(item.baseRefName ? { baseRefName: item.baseRefName } : {}),
        ...(item.headRefName ? { headRefName: item.headRefName } : {}),
      };
}
function isSameForgeItem(a: AgentAttachment, b: AgentAttachment) {
  return (
    a.type === b.type && "number" in a && "number" in b && a.number === b.number
  );
}

export function createPromptAttachments(
  host: AgentAttachmentsPort,
  clipboard: ClipboardImages,
): PromptAttachments {
  const agents = new Map<string, AgentAttachments>();
  const sent = new Map<string, readonly string[]>();
  function create(agentId: string): AgentAttachments {
    const emitter = createEmitter();
    let snapshot = EMPTY;
    function publish(patch: Partial<AttachmentsSnapshot>) {
      snapshot = { ...snapshot, ...patch };
      emitter.notify();
    }
    function add(...items: PromptAttachment[]) {
      publish({ items: [...snapshot.items, ...items] });
    }
    /** Counts as attaching until `read` settles. */
    async function attaching(read: () => Promise<string | null>) {
      publish({ attaching: snapshot.attaching + 1 });
      try {
        return await read();
      } catch (error) {
        return errorMessage(error);
      } finally {
        publish({ attaching: snapshot.attaching - 1 });
      }
    }
    async function addFile(path: string): Promise<string | null> {
      const file = localFile(path);
      if (!file) return `Not a file: ${path}`;
      const fileName = basename(path);
      const imageType = imageMimeType(path);
      const image = imageType !== null;
      // Checked before reading, so a huge file is refused at once.
      const refusal = host.refusal(agentId, {
        fileName,
        size: file.size,
        image,
      });
      if (refusal) return refusal;
      add({
        kind: "local",
        fileName,
        image,
        mimeType: imageType ?? "application/octet-stream",
        bytes: await readFile(path),
      });
      return null;
    }
    async function addClipboard(): Promise<string | null> {
      const found = await clipboard.read();
      switch (found.kind) {
        case "none":
          return NO_IMAGE;
        case "failed":
          return `Could not read the clipboard: ${found.message}`;
        case "file":
          return imageMimeType(found.path) ? addFile(found.path) : NO_IMAGE;
        case "image": {
          const { mimeType, bytes } = found;
          const file = {
            fileName: `clipboard.${mimeType.slice("image/".length)}`,
            image: true,
          };
          const refusal = host.refusal(agentId, {
            ...file,
            size: bytes.byteLength,
          });
          if (refusal) return refusal;
          add({ kind: "local", ...file, mimeType, bytes });
          return null;
        }
      }
    }
    function remove(items: readonly PromptAttachment[]) {
      publish({
        items: snapshot.items.filter((item) => !items.includes(item)),
      });
    }
    return {
      subscribe: emitter.subscribe,
      getSnapshot: () => snapshot,
      attachFile: (path) => attaching(() => addFile(path)),
      attachClipboard: () => attaching(addClipboard),
      attachForge(item) {
        const attachment = forgeAttachment(item);
        const attached = snapshot.items.some(
          (other) =>
            other.kind === "host" &&
            isSameForgeItem(other.attachment, attachment),
        );
        if (!attached) add({ kind: "host", attachment });
        return !attached;
      },
      searchForge: (cwd, query) => host.searchForge(agentId, cwd, query),
      restore(attachments) {
        add(
          ...attachments.map((attachment) => ({
            kind: "host" as const,
            attachment,
          })),
        );
      },
      async prepare(items) {
        const attachments: AgentAttachment[] = [];
        publish({ uploading: true });
        try {
          // One at a time, so large files do not crowd the connection.
          for (const item of items)
            attachments.push(
              item.kind === "host"
                ? item.attachment
                : await host.upload(agentId, item),
            );
        } finally {
          publish({ uploading: false });
        }
        const messageId = randomUUID();
        const labels = attachments
          .filter(
            (attachment) =>
              attachment.type !== "uploaded_file" ||
              attachment.role !== "image",
          )
          .map((attachment) => `[${describeAttachment(attachment).name}]`);
        if (labels.length) sent.set(messageId, labels);
        return { messageId, attachments };
      },
      remove,
      removeLast() {
        const last = snapshot.items.at(-1);
        if (last) remove([last]);
        return last !== undefined;
      },
    };
  }
  return {
    forAgent(agentId) {
      let attachments = agents.get(agentId);
      if (!attachments) {
        attachments = create(agentId);
        agents.set(agentId, attachments);
      }
      return attachments;
    },
    sent: (messageId) => sent.get(messageId) ?? NO_LABELS,
  };
}

/** What the attachment is: `image shot.png 12 KB`, `file notes.txt 3 KB`, `#12 Title`. */
export function attachmentTitle(item: PromptAttachment): string {
  const { name, size } =
    item.kind === "host"
      ? describeAttachment(item.attachment)
      : {
          name: `${item.image ? "image" : "file"} ${item.fileName}`,
          size: item.bytes.byteLength,
        };
  return size === null ? name : `${name} ${formatSize(size)}`;
}
/** The line above the prompt, leaving out what `width` has no room for; null without attachments. */
export function attachmentRow(
  { items, attaching, uploading }: AttachmentsSnapshot,
  width: number,
): string | null {
  if (!items.length) return attaching ? "Attaching…" : null;
  const titles = items.map(attachmentTitle);
  const line = (count: number) =>
    `${uploading ? "Uploading" : "Attached"}: ${[
      ...titles.slice(0, count),
      ...(count < titles.length ? [`+${titles.length - count} more`] : []),
      ...(attaching ? ["attaching…"] : []),
    ].join(" · ")}`;
  let count = titles.length;
  while (count > 1 && stringWidth(line(count)) > width) count--;
  return line(count);
}
