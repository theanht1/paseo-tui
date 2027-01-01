import type {
  AgentAttachmentsPort,
  ForgeSearchItem,
  UploadCandidate,
  UploadFile,
} from "../connection/ports.js";

export function forgeItem(
  number: number,
  overrides: Partial<ForgeSearchItem> = {},
): ForgeSearchItem {
  return {
    kind: "change_request",
    forge: "github",
    number,
    title: `Item ${number}`,
    url: `https://example.com/${number}`,
    state: "open",
    body: null,
    labels: [],
    headRefName: "feature",
    ...overrides,
  };
}
/** A host that takes every upload, recording it. */
export class FakeAttachments implements AgentAttachmentsPort {
  refused: string | null = null;
  checked: [agentId: string, file: UploadCandidate][] = [];
  uploads: [agentId: string, file: UploadFile][] = [];
  uploadError: Error | null = null;
  found: ForgeSearchItem[] = [];
  searches: [agentId: string, cwd: string, query: string][] = [];
  refusal(agentId: string, file: UploadCandidate) {
    this.checked.push([agentId, file]);
    return this.refused;
  }
  async upload(agentId: string, file: UploadFile) {
    if (this.uploadError) throw this.uploadError;
    this.uploads.push([agentId, file]);
    return {
      type: "uploaded_file" as const,
      id: `up-${this.uploads.length}`,
      fileName: file.fileName,
      mimeType: file.mimeType,
      size: file.bytes.byteLength,
      path: `/uploads/${file.fileName}`,
      ...(file.image ? { role: "image" as const } : {}),
    };
  }
  async searchForge(agentId: string, cwd: string, query: string) {
    this.searches.push([agentId, cwd, query]);
    return this.found;
  }
}
