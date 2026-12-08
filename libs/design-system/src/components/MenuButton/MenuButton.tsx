"use client";
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "../../utils/cn";
import { focusRingInset } from "../../utils/focus";
import { Button, type ButtonIntent, type ButtonSize, buttonClasses } from "../Button/Button";
import { Divider } from "../Divider/Divider";
import { Icon, type IconName } from "../Icon/Icon";
import { MenuSurface } from "../MenuSurface/MenuSurface";
import { useDismissOnOutside } from "../../hooks/useDismissOnOutside";
import type { SubNavLinkComponent } from "../SubNav/SubNav";

export enum MenuButtonTestId {
  Root = "menu-button-root",
  Trigger = "menu-button-trigger",
  Menu = "menu-button-menu",
  Item = "menu-button-item",
  Divider = "menu-button-divider",
  /** Suffixed with the heading id. */
  Heading = "menu-button-heading",
  /** Suffixed with the item id. */
  Description = "menu-button-item-description",
}

export interface MenuButtonItem {
  id: string;
  label: string;
  /** Second, dimmer line under the label (e.g. what an "add widget" option adds). */
  description?: string;
  icon?: IconName;
  disabled?: boolean;
  /** Paints the row's icon + label with the `bad` token (a destructive action). */
  danger?: boolean;
  /** Indents the row (an option listed under a {@link MenuButtonHeading}). */
  indent?: boolean;
  /** Trailing mark rendered at the row's right edge (e.g. `"+"`, `"⚙"`, `"●"`). */
  trailing?: string;
  /** Renders the row as a real link (new-tab/middle-click friendly) instead of
   *  a button, resolved through `MenuButton`'s own `linkComponent` (same
   *  router-agnostic contract as `SubNav`), defaulting to `<a>`. */
  href?: string;
  /** Fires on select. Optional so a pure-navigation `href` row needs nothing
   *  else; a row may combine both (e.g. a link with a side-effect). */
  onSelect?: () => void;
}

/** A visual divider between item groups — give it a stable `id` like any row. */
export interface MenuButtonDivider {
  id: string;
  divider: true;
}

/** A non-selectable category label above a group of (indented) rows. */
export interface MenuButtonHeading {
  id: string;
  heading: string;
}

export type MenuButtonEntry = MenuButtonItem | MenuButtonDivider | MenuButtonHeading;

function isDivider(entry: MenuButtonEntry): entry is MenuButtonDivider {
  return "divider" in entry && entry.divider === true;
}

function isHeading(entry: MenuButtonEntry): entry is MenuButtonHeading {
  return "heading" in entry;
}

/** What a custom trigger (`renderTrigger`) must spread on its button. */
export interface MenuButtonTriggerProps {
  ref: Ref<HTMLButtonElement>;
  "aria-activedescendant": string | undefined;
  "aria-controls": string;
  "aria-expanded": boolean;
  "aria-haspopup": "menu";
  /** The explicit `ariaLabel`, when one was given; spread it to name the trigger. */
  "aria-label": string | undefined;
  onClick: () => void;
  onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => void;
}

export interface MenuButtonProps {
  /** The action rows (and optional dividers) shown in the menu. */
  items: MenuButtonEntry[];
  intent?: ButtonIntent;
  size?: ButtonSize;
  /** Disables the trigger (and, transitively, the menu it would open). */
  disabled?: boolean;
  /** Accessible name for the trigger and the menu. Defaults to "Actions". A custom trigger
   *  (`renderTrigger`) receives it only when set explicitly. */
  ariaLabel?: string;
  /** Glyph of the `"kebab"` trigger. Defaults to `dots`. */
  icon?: IconName;
  /** Overrides the rendered anchor for `href` items — pass the app's
   *  `next/link` `Link`, same contract as `SubNav`. Defaults to `<a>`. */
  linkComponent?: SubNavLinkComponent;
  /**
   * `"kebab"` (default) — the original `Button`-based icon-only trigger
   * (horizontal `⋯`, `intent`/`size` apply), with a sentence-case item list —
   * unchanged for existing consumers (`RoadmapCard`, `RunDetail`).
   *
   * `"bordered"` — the ZibbyOS header overflow trigger: a square
   * outline button (vertical `⋮`) that fills panel-2 while open, opening a
   * 220px sentence-case panel with label-left /
   * trailing-mark-right rows (`AppHeader`'s `menu` slot).
   */
  variant?: "kebab" | "bordered";
  /** Renders the app's own trigger (e.g. a header control) instead of the built-in
   *  button; spread the given props on a `<button>`. The wrapper div is dropped, so
   *  the trigger is the only DOM child (the menu itself is portaled). */
  renderTrigger?: (props: MenuButtonTriggerProps, open: boolean) => ReactNode;
}

/**
 * An icon-only trigger that opens a {@link MenuSurface} of action rows: the
 * pure "overflow menu" shape `DropDownButton` doesn't cover (that one is a
 * split button with a mandatory primary segment). Shares `DropDownButton`'s
 * proven mechanics: fixed-position portal, `updateRect` on scroll/resize,
 * ArrowUp/Down + Enter/Escape/Tab keyboard nav via `aria-activedescendant`,
 * `useDismissOnOutside` outside-pointerdown close, and the menu-row markup with
 * `focusRingInset`. Keyboard `Enter` activates a row by clicking its real DOM
 * node (`document.getElementById`) rather than calling `onSelect` directly —
 * for an `href` row this makes the link's own navigation (e.g. Next's
 * client-side `Link`) fire exactly as a mouse click would, since the trigger
 * never actually hands focus to the row (`aria-activedescendant` keeps focus
 * on the trigger the whole time).
 */
export function MenuButton({
  items,
  intent = "ghost",
  size = "sm",
  disabled = false,
  ariaLabel,
  icon = "dots",
  linkComponent,
  variant = "kebab",
  renderTrigger,
}: MenuButtonProps) {
  const [open, setOpen] = useState(false);
  // Highlighted row for keyboard navigation (focus stays on the trigger; the
  // menu is driven via `aria-activedescendant`, mirroring DropDownButton).
  const [activeIndex, setActiveIndex] = useState(0);
  // The trigger's viewport rect, captured on open and kept fresh on scroll/resize,
  // so the portaled (fixed) menu can be positioned without an ancestor clipping it.
  const [rect, setRect] = useState<DOMRect | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const baseId = useId();
  const Link = linkComponent ?? "a";
  const bordered = variant === "bordered";
  const label = ariaLabel ?? "Actions";

  // Arrow-key navigation walks real rows only — dividers aren't selectable.
  const navigableIndices = items.reduce<number[]>((acc, entry, i) => {
    if (!isDivider(entry) && !isHeading(entry)) acc.push(i);
    return acc;
  }, []);
  const navCount = navigableIndices.length;
  const activeNavIdx = navCount === 0 ? -1 : Math.min(activeIndex, navCount - 1);
  const activeRow = activeNavIdx === -1 ? -1 : (navigableIndices[activeNavIdx] ?? -1);
  const itemId = (i: number) => `${baseId}-item-${i}`;

  const close = useCallback(() => setOpen(false), []);
  const menuRef = useRef<HTMLDivElement>(null);
  // The trigger is "inside", so clicking it while open is handled by its own toggle.
  useDismissOnOutside({ open, refs: [triggerRef, menuRef], onDismiss: close });

  const updateRect = useCallback(() => {
    const el = triggerRef.current;
    if (el) setRect(el.getBoundingClientRect());
  }, []);

  const openMenu = useCallback(() => {
    updateRect();
    setActiveIndex(0);
    setOpen(true);
  }, [updateRect]);

  // Reposition while open: the menu is `fixed`, so scroll/resize would otherwise
  // detach it from the trigger.
  useEffect(() => {
    if (!open) return;
    updateRect();
    const onScroll = () => updateRect();
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [open, updateRect]);

  const selectItem = useCallback(
    (item: MenuButtonItem) => {
      if (item.disabled) return;
      item.onSelect?.();
      close();
      triggerRef.current?.focus();
    },
    [close],
  );

  // See the component doc comment: clicks the row's real DOM node so an
  // `href` row's link navigation fires exactly as a mouse click would.
  const activate = useCallback(
    (i: number) => {
      const entry = items[i];
      if (!entry || isDivider(entry) || isHeading(entry) || entry.disabled) return;
      document.getElementById(`${baseId}-item-${i}`)?.click();
    },
    [items, baseId],
  );

  const handleKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) {
        openMenu();
        return;
      }
      if (navCount === 0) return;
      const delta = e.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((i) => {
        const from = i < 0 ? 0 : Math.min(i, navCount - 1);
        return (from + delta + navCount) % navCount;
      });
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (!open) openMenu();
      else if (activeRow >= 0) activate(activeRow);
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      close();
      triggerRef.current?.focus();
    } else if (e.key === "Tab" && open) {
      // Let focus leave naturally, but don't strand an open menu behind it.
      close();
    }
  };

  // Two-line (described) rows need room for the description to wrap sensibly.
  const described = items.some((e) => !isDivider(e) && !isHeading(e) && e.description);
  const panelMinWidth = described ? 280 : bordered ? 220 : 200;

  // Position the fixed surface from the trigger rect, right-aligned under the
  // trigger. Flip above the trigger when there's more room there, and clamp
  // the height so the last rows never fall off-screen.
  const menuStyle: CSSProperties | undefined = (() => {
    if (!rect) return undefined;
    const gap = 6;
    const viewportH = typeof window !== "undefined" ? window.innerHeight : 0;
    const spaceBelow = viewportH - rect.bottom - gap;
    const spaceAbove = rect.top - gap;
    const flip = spaceBelow < 160 && spaceAbove > spaceBelow;
    const available = Math.max(flip ? spaceAbove : spaceBelow, 0);
    const maxHeight = Math.min(Math.max(available, 120), viewportH * 0.6);
    const horizontal: CSSProperties = {
      left: Math.max(0, rect.right - panelMinWidth),
      minWidth: Math.max(panelMinWidth, rect.width),
    };
    return flip
      ? { bottom: viewportH - rect.top + gap, ...horizontal, maxHeight }
      : { top: rect.bottom + gap, ...horizontal, maxHeight };
  })();

  /* eslint-disable react-hooks/refs -- the ref is only forwarded to the consumer's trigger, never read here */
  const customTrigger = renderTrigger?.(
    {
      ref: triggerRef,
      "aria-activedescendant": open && activeRow >= 0 ? itemId(activeRow) : undefined,
      "aria-controls": `${baseId}-menu`,
      "aria-expanded": open,
      "aria-haspopup": "menu",
      "aria-label": ariaLabel,
      onClick: () => (open ? close() : openMenu()),
      onKeyDown: handleKeyDown,
    },
    open,
  );
  /* eslint-enable react-hooks/refs */
  const content = (
    <>
      {customTrigger ? (
        customTrigger
      ) : bordered ? (
        <button
          aria-activedescendant={open && activeRow >= 0 ? itemId(activeRow) : undefined}
          aria-controls={`${baseId}-menu`}
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label={label}
          className={cn(
            // Secondary icon button at the md footprint, so it sits flush beside
            // md header actions (run-detail ··· in the design); filled while open.
            buttonClasses({ intent: "secondary", size: "md", iconOnly: true }),
            open && "bg-panel-2 text-ink",
          )}
          data-testid={MenuButtonTestId.Trigger}
          disabled={disabled}
          onClick={() => (open ? close() : openMenu())}
          onKeyDown={handleKeyDown}
          ref={triggerRef}
          type="button"
        >
          <Icon name="dotsVertical" size="md" />
        </button>
      ) : (
        <Button
          aria-activedescendant={open && activeRow >= 0 ? itemId(activeRow) : undefined}
          aria-controls={`${baseId}-menu`}
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label={label}
          data-testid={MenuButtonTestId.Trigger}
          disabled={disabled}
          icon={icon}
          intent={intent}
          onClick={() => (open ? close() : openMenu())}
          onKeyDown={handleKeyDown}
          ref={triggerRef}
          size={size}
        />
      )}

      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <MenuSurface
            scroll
            align="end"
            aria-label={label}
            data-testid={MenuButtonTestId.Menu}
            id={`${baseId}-menu`}
            placement="fixed"
            ref={menuRef}
            role="menu"
            style={menuStyle}
          >
            <div className="p-1">
              {items.map((entry, i) => {
                if (isDivider(entry)) {
                  return (
                    <div
                      className="my-1"
                      data-testid={`${MenuButtonTestId.Divider}-${entry.id}`}
                      key={entry.id}
                    >
                      <Divider />
                    </div>
                  );
                }

                if (isHeading(entry)) {
                  return (
                    <div
                      className="px-[10px] pt-[6px] pb-[2px] font-sans text-meta text-ink-3"
                      data-testid={`${MenuButtonTestId.Heading}-${entry.id}`}
                      key={entry.id}
                      role="presentation"
                    >
                      {entry.heading}
                    </div>
                  );
                }

                const item = entry;
                const active = i === activeRow;
                const danger = item.danger && !item.disabled;
                const toneClass = danger ? "text-bad" : "text-ink";
                const rowClass = cn(
                  "w-full flex items-center gap-2.5 rounded-sm cursor-pointer border-none text-left",
                  "py-[7px] pr-[10px] font-sans text-body",
                  item.indent ? "pl-[22px]" : "pl-[10px]",
                  focusRingInset,
                  "transition-colors duration-100 motion-reduce:transition-none",
                  item.disabled
                    ? "cursor-not-allowed opacity-50"
                    : active
                      ? "bg-raised"
                      : "bg-transparent hover:bg-raised",
                );
                const content = (
                  <>
                    {item.icon && (
                      <Icon name={item.icon} size="sm" tone={danger ? "bad" : undefined} />
                    )}
                    {item.description ? (
                      <span className="flex min-w-0 flex-1 flex-col gap-[2px]">
                        <span className={cn("font-medium", toneClass)}>{item.label}</span>
                        <span
                          className="text-meta text-ink-3"
                          data-testid={`${MenuButtonTestId.Description}-${item.id}`}
                        >
                          {item.description}
                        </span>
                      </span>
                    ) : (
                      <span className={cn("flex-1", toneClass)}>{item.label}</span>
                    )}
                    {item.trailing && <span className="text-ink-3">{item.trailing}</span>}
                  </>
                );

                if (item.href) {
                  return (
                    <Link
                      aria-disabled={item.disabled || undefined}
                      className={rowClass}
                      data-testid={`${MenuButtonTestId.Item}-${item.id}`}
                      href={item.href}
                      id={itemId(i)}
                      key={item.id}
                      onClick={() => selectItem(item)}
                      onPointerMove={() =>
                        !item.disabled && setActiveIndex(navigableIndices.indexOf(i))
                      }
                      role="menuitem"
                    >
                      {content}
                    </Link>
                  );
                }

                return (
                  <button
                    aria-disabled={item.disabled || undefined}
                    className={rowClass}
                    data-testid={`${MenuButtonTestId.Item}-${item.id}`}
                    id={itemId(i)}
                    key={item.id}
                    onClick={() => selectItem(item)}
                    onPointerMove={() =>
                      !item.disabled && setActiveIndex(navigableIndices.indexOf(i))
                    }
                    role="menuitem"
                    type="button"
                  >
                    {content}
                  </button>
                );
              })}
            </div>
          </MenuSurface>,
          document.body,
        )}
    </>
  );
  return renderTrigger ? (
    content
  ) : (
    <div className="relative inline-flex" data-testid={MenuButtonTestId.Root}>
      {content}
    </div>
  );
}
