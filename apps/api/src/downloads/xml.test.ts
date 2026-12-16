import { describe, expect, it } from "vitest";
import { childText, parseXml } from "./xml";

describe("parseXml", () => {
  it("reads elements, entities, CDATA and repeated children", () => {
    const root = parseXml(
      `﻿<?xml version="1.0"?>\n<response a="1"><status>OK</status><!-- x --><name>A &amp; B &#x10d;&#269;</name><file><ident>1</ident></file><file><![CDATA[<b>]]></file><empty/></response>\n`,
    );
    expect(childText(root, "name")).toBe("A & B čč");
    expect(root.children.filter((c) => c.name === "file")).toHaveLength(2);
    expect(root.children[3]?.text).toBe("<b>");
    expect(childText(root, "empty")).toBe("");
    expect(childText(root, "missing")).toBeUndefined();
  });

  it.each([
    ["empty", ""],
    ["an HTML page", "<!DOCTYPE html><html></html>"],
    ["a custom entity", '<!DOCTYPE r [<!ENTITY x "y">]><r>&x;</r>'],
    ["an unknown entity", "<r>&x;</r>"],
    ["a wrong closing tag", "<r><a></r></a>"],
    ["an unclosed element", "<r><a>"],
    ["two roots", "<r/><r/>"],
    ["text outside the root", "<r/>x"],
    ["deep nesting", "<a>".repeat(50) + "</a>".repeat(50)],
  ])("rejects %s", (_what, xml) => {
    expect(() => parseXml(xml)).toThrow();
  });
});
