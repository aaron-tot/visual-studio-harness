/**
 * Detects whether a react-markdown `pre` node is a fenced ```html block and, if
 * so, returns the raw fence text. Walks the hast node structurally so no type
 * import from `hast` is required.
 */

const HTML_FENCE_CLASSES = new Set(["language-html", "language-htm"]);

interface HastLike {
  type?: unknown;
  tagName?: unknown;
  properties?: unknown;
  children?: unknown;
  value?: unknown;
}

function asNode(value: unknown): HastLike | null {
  return typeof value === "object" && value !== null ? (value as HastLike) : null;
}

function classList(node: HastLike): string[] {
  const properties = node.properties;
  if (typeof properties !== "object" || properties === null) return [];
  const raw = (properties as { className?: unknown }).className;
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === "string") return raw.split(/\s+/);
  return [];
}

function textOf(node: HastLike): string {
  if (typeof node.value === "string") return node.value;
  if (!Array.isArray(node.children)) return "";
  return node.children.map((child) => {
    const childNode = asNode(child);
    return childNode ? textOf(childNode) : "";
  }).join("");
}

/**
 * Returns the text of a ```html / ```htm code fence, or null when the node is
 * any other kind of pre block.
 */
export function extractHtmlFence(node: unknown): string | null {
  const pre = asNode(node);
  if (!pre || !Array.isArray(pre.children)) return null;

  const code = pre.children
    .map(asNode)
    .find((child): child is HastLike => child !== null && child.tagName === "code");
  if (!code) return null;

  const isHtml = classList(code).some((name) => HTML_FENCE_CLASSES.has(name));
  return isHtml ? textOf(code) : null;
}
