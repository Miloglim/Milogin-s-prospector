export interface MimeStructureNode {
  part?: string;
  type?: string;
  parameters?: Record<string, string> | Map<string, string>;
  disposition?: string;
  dispositionParameters?: { filename?: string };
  childNodes?: MimeStructureNode[];
  size?: number;
}

export interface TextPartCandidate {
  part: string;
  type: "text/html" | "text/plain";
  size?: number;
  charset?: string;
}

export interface InlineImagePart {
  part: string;
  type: string;
  contentId: string;
}

const CONTENT_ID_BRACKETS = /^<|>$/g;

function structureParameter(node: MimeStructureNode, key: string): string | undefined {
  const parameters = node.parameters;
  if (!parameters) return undefined;
  if (parameters instanceof Map) return parameters.get(key) ?? parameters.get(key.toLowerCase());
  const record = parameters as Record<string, string>;
  return record[key] ?? record[key.toLowerCase()];
}

/** Prefer the rendered HTML alternative; ignore attachment text parts. */
export function preferredTextPart(node: MimeStructureNode | undefined): TextPartCandidate | null {
  const found: TextPartCandidate[] = [];
  const walk = (current: MimeStructureNode) => {
    if (current.childNodes?.length) {
      for (const child of current.childNodes) walk(child);
      return;
    }
    const type = current.type?.toLowerCase();
    if (type !== "text/html" && type !== "text/plain") return;
    if (current.disposition?.toLowerCase() === "attachment") return;
    if (current.dispositionParameters?.filename) return;
    found.push({ part: current.part || "1", type, size: current.size, charset: structureParameter(current, 'charset') });
  };
  if (node) walk(node);
  return found.find(item => item.type === "text/html") ?? found[0] ?? null;
}

/** Collect inline image leaves so cid: references can be turned into data URLs. */
export function inlineImageParts(node: MimeStructureNode | undefined): InlineImagePart[] {
  const found: InlineImagePart[] = [];
  const walk = (current: MimeStructureNode) => {
    if (current.childNodes?.length) {
      for (const child of current.childNodes) walk(child);
      return;
    }
    const type = current.type?.toLowerCase();
    if (!type?.startsWith('image/') || current.disposition?.toLowerCase() === 'attachment') return;
    const contentId = String((current as MimeStructureNode & { id?: string }).id ?? '').trim().replace(CONTENT_ID_BRACKETS, '');
    if (!contentId || !current.part) return;
    found.push({ part: current.part, type, contentId });
  };
  if (node) walk(node);
  return found;
}
