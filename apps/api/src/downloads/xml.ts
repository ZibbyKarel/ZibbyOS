/** One element: its direct text and its child elements in order. */
export interface XmlNode {
  name: string;
  text: string;
  children: XmlNode[];
}

const MAX_DEPTH = 8;
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
/** Declaration, comment, CDATA, tag or text; sticky, so anything else is an error. */
const TOKEN =
  /<\?xml[^>]*\?>|<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([A-Za-z_][\w.-]*)(?:\s+[A-Za-z_][\w:.-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*\s*(\/?)>|([^<]+)/y;

function decode(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(\w+));/gi, (_all, dec, hex, name) => {
    if (name !== undefined) {
      const known = NAMED[name as string];
      if (known === undefined) throw new Error(`unknown XML entity "${name}"`);
      return known;
    }
    const code = dec ? Number.parseInt(dec, 10) : Number.parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

/**
 * Strict parser for the small XML replies of hoster APIs: elements, text, CDATA, the five named
 * entities. No DOCTYPE (so no custom entities), no processing instructions; throws on anything
 * malformed.
 */
export function parseXml(xml: string): XmlNode {
  const top: XmlNode = { name: "", text: "", children: [] };
  const stack: XmlNode[] = [top];
  const source = xml.replace(/^﻿/, "");
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < source.length) {
    const match = TOKEN.exec(source);
    if (!match) throw new Error("malformed XML");
    const [, cdata, closing, name, selfClosing, text] = match;
    const current = stack[stack.length - 1] as XmlNode;
    if (name !== undefined) {
      if (closing) {
        if (selfClosing || stack.length === 1 || current.name !== name)
          throw new Error("malformed XML: unexpected closing tag");
        stack.pop();
        continue;
      }
      const node: XmlNode = { name, text: "", children: [] };
      current.children.push(node);
      if (!selfClosing) stack.push(node);
      if (stack.length > MAX_DEPTH) throw new Error("XML is nested too deep");
    } else if (cdata !== undefined) current.text += cdata;
    else if (text !== undefined) current.text += decode(text);
  }
  const root = top.children[0];
  if (stack.length !== 1 || !root || top.children.length !== 1 || top.text.trim())
    throw new Error("malformed XML: expected one root element");
  return root;
}

/** Trimmed text of the first child called `name`, or `undefined`. */
export function childText(node: XmlNode, name: string): string | undefined {
  return node.children.find((c) => c.name === name)?.text.trim();
}
