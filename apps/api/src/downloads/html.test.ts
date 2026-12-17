import { describe, expect, it } from "vitest";
import { scanTags } from "./html";

describe("scanTags", () => {
  it("reads quoted, unquoted and empty attributes and the text after a tag", () => {
    const [form, input, b] = scanTags(
      `<FORM method=post action=/free/?a=1&amp;b=2 target='x y'><input disabled value=""/><b class=k>A &lt; B\n c</b>`,
    );
    expect(form).toMatchObject({
      name: "form",
      attrs: { method: "post", action: "/free/?a=1&b=2", target: "x y" },
    });
    expect({ ...input?.attrs }).toEqual({ disabled: "", value: "" });
    expect(b?.text).toBe("A < B c");
  });

  it("ignores comments, scripts and styles, also unterminated ones", () => {
    const names = (html: string) => scanTags(html).map((t) => t.name);
    expect(names(`<!-- <form> --><script>"<form>"</script><style><form></style><p>`)).toEqual([
      "p",
    ]);
    expect(names(`<p><!-- <form>`)).toEqual(["p"]);
    expect(names(`<p><script><form>`)).toEqual(["p"]);
  });

  it("keeps the first of repeated attributes and has no inherited ones", () => {
    const [tag] = scanTags(`<a href=1 href=2 __proto__=x>`);
    expect(tag?.attrs.href).toBe("1");
    expect(tag?.attrs.constructor).toBeUndefined();
  });

  it("stays linear on hostile input", () => {
    const started = Date.now();
    for (const evil of ["<a ", "<a b='", "<!--", "<", "<script>", '<a b="c" ', "&#1", "<a =="])
      scanTags(evil.repeat(150_000));
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});
