"use client";

import { type CSSProperties, type ComponentProps } from "react";
import MDEditor from "@uiw/react-md-editor";
import "@uiw/react-md-editor/markdown-editor.css";
import { cn } from "../../utils/cn";
import {
  type HighlightRange,
  buildSegments,
  markToneClass,
} from "../form/HighlightTextAreaField/highlightSegments";

/**
 * The renderer's `components` prop type, pulled off `MDEditor.Markdown` itself
 * instead of importing `react-markdown` directly: it's a transitive dependency
 * (via `@uiw/react-markdown-preview`), not one of ours, so importing its types
 * by name would reach past a package we don't declare.
 */
type MarkdownRendererComponents = ComponentProps<typeof MDEditor.Markdown>["components"];

export enum MarkdownTestId {
  Root = "markdown-view",
  Heading = "markdown-heading",
  ListItem = "markdown-list-item",
  Strong = "markdown-strong",
  CodeBlock = "markdown-code-block",
  /** A span marked by the `highlight` prop. */
  Mark = "markdown-mark",
  /** An image `allowImage` rejected, rendered as a link instead. */
  BlockedImage = "markdown-blocked-image",
}

/** Minimal shape of the mdast nodes the escape plugin walks (no external dep). */
interface MdNode {
  type: string;
  children?: MdNode[];
  value?: string;
  url?: string;
  alt?: string;
  data?: { hProperties?: Record<string, string> };
}

const IMG_TAG = /<img\b([^>]*?)\/?>/gi;
/** Layout wrappers GitHub bodies put around pasted images; dropped, never rendered. */
const IMG_WRAPPER = /<\/?(?:p|div|br)\b[^>]*>/gi;
const ATTR = /([a-z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const unentity = (v: string) =>
  v
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

/**
 * Raw HTML made only of `<img>` tags (plus bare p/div/br wrappers) as image nodes, keeping
 * just `src` (http(s) only), `alt` and numeric `width`/`height`; every other attribute (event
 * handlers, style, srcset…) is dropped. `null` for anything else, which stays literal text.
 */
function htmlImages(html: string): MdNode[] | null {
  const tags = [...html.matchAll(IMG_TAG)];
  if (tags.length === 0) return null;
  if (html.replace(IMG_TAG, "").replace(IMG_WRAPPER, "").trim() !== "") return null;
  const images: MdNode[] = [];
  for (const tag of tags) {
    const attrs: Record<string, string> = {};
    for (const m of (tag[1] ?? "").matchAll(ATTR))
      attrs[(m[1] ?? "").toLowerCase()] = unentity(m[2] ?? m[3] ?? "");
    const src = attrs.src ?? "";
    if (!/^https?:\/\//i.test(src)) return null;
    const size = (v: string | undefined) => (v && /^\d{1,5}$/.test(v) ? v : undefined);
    const width = size(attrs.width);
    const height = size(attrs.height);
    images.push({
      type: "image",
      url: src,
      alt: attrs.alt ?? "",
      data: { hProperties: { ...(width && { width }), ...(height && { height }) } },
    });
  }
  return images;
}

/**
 * Remark plugin: re-type raw-HTML mdast nodes (`<Foo>`, `<div>` written inline in
 * prose) as plain text, so the renderer shows the literal tag instead of letting
 * the downstream `rehype-raw` parse it into an (often empty, invisible) element.
 * Fenced/inline code is a `code`/`inlineCode` node, not `html`, so it is untouched.
 * The one exception is a safe `<img>` ({@link htmlImages}): GitHub PR bodies embed
 * pasted screenshots that way, so it becomes a markdown image (then subject to `allowImage`).
 * Used by {@link Markdown} unless `escapeHtml={false}`: the right choice for
 * untrusted model/agent output (it also closes a raw-HTML injection vector). A
 * hand-rolled walk keeps `unist-util-visit` out of the dependency surface.
 */
function remarkEscapeRawHtml() {
  return (tree: MdNode): void => {
    const walk = (node: MdNode, parent?: MdNode): void => {
      if (node.type === "html") {
        const images = htmlImages(node.value ?? "");
        if (!images) node.type = "text";
        else if (parent?.type === "paragraph") {
          // inline html is one tag per node, so there is exactly one image
          Object.assign(node, images[0], { value: undefined });
        } else {
          node.type = "paragraph";
          node.children = images;
          node.value = undefined;
        }
        return;
      }
      node.children?.forEach((child) => walk(child, node));
    };
    walk(tree);
  };
}

const ESCAPE_HTML_PLUGINS = [remarkEscapeRawHtml];

/** Minimal shape of the hast nodes the highlight plugin walks (no external dep). */
interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

/** Code is shown verbatim — a mention-looking token inside it is not a mention. */
const NO_HIGHLIGHT_TAGS = new Set(["code", "pre"]);

/**
 * Rehype plugin: split every text node by `highlight(text)` into plain text and
 * `<mark>` elements tinted like `HighlightTextAreaField`'s backdrop (same segmenter,
 * same tones). Ranges are per text node, so a token split by inline formatting
 * (`@Bob **Smith**`) is not matched across the boundary.
 */
function rehypeHighlight(highlight: (text: string) => HighlightRange[]) {
  return () =>
    (tree: HastNode): void => {
      const walk = (node: HastNode): void => {
        if (!node.children || (node.tagName && NO_HIGHLIGHT_TAGS.has(node.tagName))) return;
        node.children = node.children.flatMap((child): HastNode[] => {
          if (child.type !== "text" || !child.value) {
            walk(child);
            return [child];
          }
          const ranges = highlight(child.value);
          if (ranges.length === 0) return [child];
          return buildSegments(child.value, ranges).map((seg) =>
            seg.mark
              ? {
                  type: "element",
                  tagName: "mark",
                  properties: {
                    className: cn(markToneClass(seg.tone), "text-inherit"),
                    "data-testid": MarkdownTestId.Mark,
                  },
                  children: [{ type: "text", value: seg.text }],
                }
              : { type: "text", value: seg.text },
          );
        });
      };
      walk(tree);
    };
}

/**
 * Tags the rendered nodes tests (and any future caller) need to select by id
 * rather than by role/text/querySelector: headings, list items, bold text, and
 * code blocks. Passed as `components` to the underlying `react-markdown` renderer.
 */
const testIdComponents: MarkdownRendererComponents = {
  h1: (props) => <h1 data-testid={MarkdownTestId.Heading} {...props} />,
  h2: (props) => <h2 data-testid={MarkdownTestId.Heading} {...props} />,
  h3: (props) => <h3 data-testid={MarkdownTestId.Heading} {...props} />,
  h4: (props) => <h4 data-testid={MarkdownTestId.Heading} {...props} />,
  h5: (props) => <h5 data-testid={MarkdownTestId.Heading} {...props} />,
  h6: (props) => <h6 data-testid={MarkdownTestId.Heading} {...props} />,
  li: (props) => <li data-testid={MarkdownTestId.ListItem} {...props} />,
  strong: (props) => <strong data-testid={MarkdownTestId.Strong} {...props} />,
  code: (props) => <code data-testid={MarkdownTestId.CodeBlock} {...props} />,
};

/**
 * Map the third-party renderer's GitHub-primer colour variables onto the live
 * z.i.b.b.y tokens so rendered markdown inherits the HUD palette (mirrors the
 * mapping `MarkdownEditor` uses for the editor). The cast keeps the CSS custom
 * properties type-safe in `style`.
 */
const themeVars = {
  "--color-canvas-default": "transparent",
  "--color-canvas-subtle": "var(--color-surface)",
  "--color-border-default": "var(--color-border)",
  "--color-border-muted": "var(--color-border)",
  "--color-fg-default": "var(--color-foreground)",
  "--color-fg-muted": "var(--color-foreground-dim)",
  "--color-fg-subtle": "var(--color-foreground-faint)",
  "--color-accent-fg": "var(--color-accent)",
  "--color-accent-emphasis": "var(--color-accent)",
  "--color-neutral-muted": "var(--color-surface)",
} as CSSProperties;

export type MarkdownVariant = "default" | "prose";

/** Prose variant: open links in a new tab and never leak the referrer — the
 *  chat transcript / entity-detail reading treatment (`MarkdownProse`'s old
 *  behaviour, ported in here as of ZA-07). */
const proseComponents: MarkdownRendererComponents = {
  ...testIdComponents,
  a: ({ href, children }) =>
    // An app-relative path (`/x`, not `//host`) stays in the same tab; everything else leaves it.
    href && /^\/(?!\/)/.test(href) ? (
      <a href={href}>{children}</a>
    ) : (
      <a href={href} rel="noreferrer" target="_blank">
        {children}
      </a>
    ),
};

export interface MarkdownProps {
  /** Markdown source to render (the note/document body, no frontmatter). */
  source: string;
  /**
   * Render raw HTML tokens (`<Foo>`, `<div>`) in prose as literal text instead of
   * parsing them as HTML. Defaults to `true`: model, vault and remote markdown must never
   * become live DOM (the renderer runs `rehype-raw` with no sanitizer, so an
   * `<iframe srcdoc>` would execute in the app origin). Safe `<img>` tags still render.
   * `false` only for content no model or remote party can write.
   */
  escapeHtml?: boolean;
  /**
   * `"default"` (the GitHub-primer dark theme, entity/detail bodies) or
   * `"prose"` — reading typography scoped to `.md-prose` (`theme/globals.css`),
   * driven entirely by design tokens rather than a fixed dark palette. Used by
   * the chat transcript, which renders over varying backgrounds. Links open in
   * a new tab under `"prose"` (app-relative `/paths` stay in the same tab).
   */
  variant?: MarkdownVariant;
  /**
   * Character spans to mark in each rendered text run (never inside code) — e.g. the
   * `@mentions` of a submitted brief, so they read as highlighted as they did while
   * typed. Called per text node with that node's text. Keep the callback stable
   * (memoised) — it is part of the plugin list.
   */
  highlight?: (text: string) => HighlightRange[];
  /**
   * Image source allowlist. When set, an image whose `src` fails it is not loaded (no tracking
   * pixels from untrusted bodies) and renders as a plain link to the source instead.
   */
  allowImage?: (src: string) => boolean;
  /** Tight reading rhythm for the default theme: no list indent, small paragraph and item gaps. */
  compact?: boolean;
}

function withImageGuard(
  components: MarkdownRendererComponents,
  allowImage: ((src: string) => boolean) | undefined,
): MarkdownRendererComponents {
  if (!allowImage) return components;
  return {
    ...components,
    img: ({ src, alt, title, width, height }) => {
      const url = typeof src === "string" ? src : "";
      if (url && allowImage(url))
        return (
          // a plain <img>: the DS is framework-agnostic (no next/image)
          // eslint-disable-next-line @next/next/no-img-element
          <img
            alt={alt}
            className="h-auto max-w-full"
            height={height}
            src={url}
            title={title}
            width={width}
          />
        );
      return (
        <a data-testid={MarkdownTestId.BlockedImage} href={url} rel="noreferrer" target="_blank">
          {alt || url}
        </a>
      );
    },
  };
}

/**
 * Read-only markdown viewer that renders a markdown body (headings, lists,
 * emphasis, code, links) themed to the design-system tokens. Wraps
 * `@uiw/react-md-editor`'s `Markdown` renderer (already a dependency via
 * {@link MarkdownEditor}), so it adds no new dependency and no hand-rolled parser.
 * Frontmatter is owned elsewhere and never rendered here.
 */
export function Markdown({
  source,
  escapeHtml = true,
  variant = "default",
  highlight,
  allowImage,
  compact = false,
}: MarkdownProps) {
  const rehypePlugins = highlight ? [rehypeHighlight(highlight)] : undefined;
  if (variant === "prose") {
    return (
      <div className="md-prose" data-testid={MarkdownTestId.Root}>
        <MDEditor.Markdown
          components={withImageGuard(proseComponents, allowImage)}
          rehypePlugins={rehypePlugins}
          remarkPlugins={escapeHtml ? ESCAPE_HTML_PLUGINS : undefined}
          source={source}
          style={{ background: "transparent", color: "inherit", fontFamily: "inherit" }}
        />
      </div>
    );
  }
  return (
    <div
      className={compact ? "md-compact" : undefined}
      data-color-mode="dark"
      data-testid={MarkdownTestId.Root}
    >
      {/* The vars go on the renderer's own root: the library's
          `[data-color-mode*=dark] .wmde-markdown` rule re-declares the primer
          palette there, so vars set on the wrapper are shadowed (light-grey
          text on the light theme). */}
      <MDEditor.Markdown
        components={withImageGuard(testIdComponents, allowImage)}
        rehypePlugins={rehypePlugins}
        remarkPlugins={escapeHtml ? ESCAPE_HTML_PLUGINS : undefined}
        source={source}
        // The renderer defaults to 16 px; the Bridge reading voice is 13.5 / 1.55.
        style={{
          ...themeVars,
          background: "transparent",
          fontSize: "var(--text-reading)",
          lineHeight: 1.55,
        }}
      />
    </div>
  );
}
