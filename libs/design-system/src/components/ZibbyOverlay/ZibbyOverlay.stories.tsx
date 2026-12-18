import type { Meta, StoryObj } from "@storybook/react";
import { useRef, useState } from "react";
import { cn } from "../../utils/cn";
import { Button } from "../Button/Button";
import { CanvasCard } from "../CanvasCard/CanvasCard";
import { CanvasPanel } from "../CanvasPanel/CanvasPanel";
import { Icon } from "../Icon/Icon";
import { Kbd } from "../Kbd/Kbd";
import {
  ZibbySessionBreadcrumb,
  ZibbySessionPanel,
  ZibbySessionSection,
  ZibbySubagentGroup,
  ZibbySubagentRow,
} from "../ZibbySessionPanel/ZibbySessionPanel";
import { type ZibbyHistoryGroup, ZibbyHistoryPanel } from "../ZibbyHistoryPanel/ZibbyHistoryPanel";
import { ZibbyOrb, type ZibbyOrbState } from "../ZibbyOrb/ZibbyOrb";
import { ZibbyPresence } from "../ZibbyPresence/ZibbyPresence";
import { ZibbyVoiceDock } from "../ZibbyVoiceDock/ZibbyVoiceDock";
import { ZibbyOverlay, type ZibbyOverlayPhase, type ZibbyOverlayProps } from "./ZibbyOverlay";

const meta: Meta<typeof ZibbyOverlay> = {
  title: "DesignSystem/ZibbyOverlay",
  component: ZibbyOverlay,
  parameters: { layout: "fullscreen" },
};
export default meta;

type Story = StoryObj<typeof ZibbyOverlay>;

const bubble = "max-w-[80%] rounded-2xl px-3.5 py-2.5 text-[14px]";

const groups: ZibbyHistoryGroup[] = [
  {
    label: "Today",
    items: [
      {
        id: "a",
        title: "@Delivery let's process this issue",
        time: "09:10",
        active: true,
        status: "running",
        statusLabel: "Working",
      },
      { id: "b", title: "Morning briefing", time: "08:02" },
      { id: "c", title: "Why is CI red?", time: "07:40" },
    ],
  },
];

interface DemoProps extends Partial<ZibbyOverlayProps> {
  startOpen?: boolean;
  withSide?: boolean;
  listening?: boolean;
  startHistoryOpen?: boolean;
  /** Orb state while open. */
  state?: ZibbyOrbState;
  statusLine?: string;
}

function Demo({
  compact,
  dropActive,
  empty,
  tone,
  listening = false,
  startOpen = false,
  startHistoryOpen = true,
  withSide = false,
  state = "work",
  statusLine = "Working · Delivery phase 3/5",
}: DemoProps) {
  const [sideOn, setSideOn] = useState(withSide);
  const [sideMode, setSideMode] = useState<"split" | "full">("split");
  const [open, setOpen] = useState(startOpen);
  const [history, setHistory] = useState(startHistoryOpen);
  const [historyWidth, setHistoryWidth] = useState(248);
  const [query, setQuery] = useState("");
  const [orbState, setOrbState] = useState<ZibbyOrbState>(startOpen ? state : "sleep");
  const [origin, setOrigin] = useState<{ x: number; y: number } | null>({ x: 34, y: 26 });
  const knot = useRef<HTMLButtonElement>(null);

  const toggle = () => {
    const r = knot.current?.getBoundingClientRect();
    if (r) setOrigin({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
    setOpen((o) => !o);
  };
  const onPhase = (p: ZibbyOverlayPhase) =>
    setOrbState(
      p === "summoning" ? "wake" : p === "open" ? state : p === "leaving" ? "wake" : "sleep",
    );

  return (
    <div className="flex h-screen w-full flex-col gap-4 bg-background p-4 text-ink">
      <div className="flex items-center gap-3">
        <button
          aria-label="Summon Zibby"
          className="grid size-[34px] place-items-center rounded-full border border-line-2"
          onClick={toggle}
          ref={knot}
          type="button"
        >
          <Icon name="sparkles" size="md" />
        </button>
        <Button onClick={toggle}>{open ? "Close overlay" : "Open overlay"}</Button>
        <Button intent="secondary" onClick={() => setSideOn((v) => !v)}>
          {sideOn ? "Hide canvas" : "Show canvas"}
        </Button>
        <span className="text-[12px] text-ink-3">
          The orb flies from the round button at the top left.
        </span>
      </div>
      <p className="text-ink-2">Page content behind the overlay.</p>
      <ZibbyOverlay
        attachments={
          <span className="inline-flex items-center gap-2 rounded-lg border border-line-2 bg-panel-2 px-2.5 py-1.5 text-[12px]">
            <Icon name="file" size="sm" /> pipeline-8815.log
          </span>
        }
        compact={compact}
        composer={
          <div className="flex items-center gap-2.5 rounded-[22px] border border-line-2 bg-panel p-2 shadow-pop">
            <Button icon="mic" intent="secondary" size="sm">
              Hold Space and talk
            </Button>
            <input
              aria-label="Message"
              className="min-w-0 flex-1 bg-transparent px-2 text-[14px] text-ink outline-none placeholder:text-ink-3"
              placeholder="or type…"
            />
            <Button aria-label="Send" icon="arrow" intent="primary" size="sm" />
          </div>
        }
        dropActive={dropActive}
        dropHint="Zibby reads them and attaches them to the conversation"
        dropTitle="Drop files here"
        empty={empty}
        footer={
          <div className="flex items-center gap-2.5 text-[12px] text-ink-3">
            <span>Hold Space</span>
            <span className="flex-1" />
            <span>Esc closes</span>
          </div>
        }
        headerActions={
          <Button icon="plus" intent="ghost" size="sm">
            New chat
          </Button>
        }
        hint="Release Space to send"
        history={
          <ZibbyHistoryPanel
            count={3}
            groups={groups}
            onClose={() => setHistory(false)}
            onOpen={() => {}}
            onQueryChange={setQuery}
            query={query}
          />
        }
        historyCollapsed={
          <ZibbyHistoryPanel
            collapsed
            groups={groups}
            onExpand={() => setHistory(true)}
            onOpen={() => {}}
            onQueryChange={setQuery}
            query={query}
          />
        }
        historyLabel="History"
        historyOpen={history}
        historyResizeLabel="Resize history"
        historyWidth={historyWidth}
        label="Zibby"
        onHistoryWidthChange={setHistoryWidth}
        onOpenChange={setOpen}
        onPhaseChange={onPhase}
        onSideDismiss={(m) => (m === "full" ? setSideMode("split") : setSideOn(false))}
        open={open}
        orb={(size) => <ZibbyOrb size={size} state={listening ? "listen" : orbState} />}
        origin={origin}
        pinned={
          compact && sideOn ? (
            <CanvasCard
              onOpen={() => setSideOn(false)}
              size="pin"
              src="about:blank"
              title="Demo"
              version={2}
            />
          ) : undefined
        }
        presence={
          <ZibbyPresence
            elapsed={empty || listening ? undefined : "2:14"}
            live={!empty && !listening}
            onRename={() => undefined}
            status={empty ? "Here for you" : listening ? "Listening…" : statusLine}
            title={empty ? "New conversation" : "@Delivery let's process this issue"}
            tone={empty ? "idle" : listening ? "thinking" : (tone ?? "working")}
          />
        }
        scrollKey={1}
        session={
          <ZibbySessionPanel onHide={() => undefined} summary="1 agent · 1 pinned" title="Session">
            <ZibbySessionSection count="1 running" id="agents" label="Subagents">
              <ZibbySubagentGroup
                live
                elapsed="2:14"
                icon="run"
                meta="phase 3/5"
                title="Delivery"
                tone="working"
              >
                <ZibbySubagentRow
                  dim
                  elapsed="1:29"
                  meta="2 done"
                  name="✓ architect, plan"
                  tone="done"
                />
                <ZibbySubagentRow
                  live
                  elapsed="0:45"
                  meta="sonnet"
                  name="coder"
                  onSelect={() => setSideOn(true)}
                  tone="working"
                />
              </ZibbySubagentGroup>
            </ZibbySessionSection>
            <ZibbySessionSection count="1" hint="⌘1" id="pinned" label="Pinned">
              <Button onClick={() => setSideOn(true)}>Demo canvas</Button>
            </ZibbySessionSection>
          </ZibbySessionPanel>
        }
        side={
          sideOn ? (
            <CanvasPanel
              full={sideMode === "full"}
              onClose={() => setSideOn(false)}
              onToggleFull={() => setSideMode((m) => (m === "full" ? "split" : "full"))}
              src="about:blank"
              status="ready"
              title="Demo canvas"
              version={2}
            />
          ) : undefined
        }
        sideHeader={
          <ZibbySessionBreadcrumb
            current="Demo canvas"
            onBack={() => setSideOn(false)}
            position={{ index: 1, total: 1 }}
            trail={["Pinned"]}
          />
        }
        sideMode={sideMode}
        suggestions={<span>Try saying: &ldquo;what needs me today?&rdquo;</span>}
        thread={
          empty ? (
            <>
              <h3 className="m-0 mt-2.5 text-[28px] font-semibold tracking-[-0.035em]">
                Good morning.
              </h3>
              <p className="m-0 text-[14.5px] text-ink-2">Hold Space and talk, or type.</p>
            </>
          ) : (
            <>
              <div className={`${bubble} self-end border border-line-2 bg-panel-2`}>
                Why is the build red?
              </div>
              <div className={`${bubble} text-ink-2`}>
                Pipeline 8815 failed on the lint step: two unused imports in the API module. I
                prepared a fix on a branch.
              </div>
              <div className={`${bubble} self-end border border-line-2 bg-panel-2`}>
                Open the PR.
              </div>
            </>
          )
        }
        toast={
          history ? (
            <div className="flex h-[38px] items-center rounded-full bg-ink px-4 text-[13px] text-on-ink">
              Conversation cleared
            </div>
          ) : undefined
        }
        tone={tone}
        voiceDock={
          listening ? (
            <ZibbyVoiceDock
              final="Hand the parked rebase to the agent,"
              hints={
                <>
                  <span>
                    release <Kbd>Space</Kbd> = send
                  </span>
                  <span>
                    <Kbd>Esc</Kbd> cancel
                  </span>
                </>
              }
              interim="so I don't…"
              level={0.6}
              status="Listening · English"
            />
          ) : undefined
        }
      />
    </div>
  );
}

const scenes = {
  active: {},
  split: { withSide: true },
  listening: { listening: true, startHistoryOpen: false, state: "listen" },
  empty: { empty: true, startHistoryOpen: false, state: "ready" },
  needs: { state: "needs", statusLine: "Waiting for you · push + PR", tone: "blocked" },
  compact: { compact: true, startHistoryOpen: false },
} satisfies Record<string, DemoProps>;

const overviewScenes: { scene: keyof typeof scenes; title: string; height: number }[] = [
  { scene: "active", title: "A · active conversation", height: 900 },
  { scene: "split", title: "B · split with a side panel", height: 900 },
  { scene: "needs", title: "Needs you · amber header", height: 900 },
  { scene: "listening", title: "D · listening", height: 720 },
  { scene: "empty", title: "E · empty conversation", height: 720 },
  { scene: "compact", title: "Compact · phone", height: 780 },
];

/**
 * The main states stacked. Each overlay is a full-screen portal with its own focus trap and Esc,
 * so every scene renders in its own frame (the Playground story with that scene).
 */
export const Overview: Story = {
  render: () => (
    <div className="flex flex-col gap-6 bg-background p-6 text-ink">
      {overviewScenes.map(({ scene, title, height }) => (
        <section className="flex flex-col gap-2" key={scene}>
          <h3 className="m-0 text-[13px] font-semibold text-ink-2">{title}</h3>
          <iframe
            className={cn(
              "rounded-[18px] border border-line-2 bg-background",
              scene === "compact" ? "w-[390px]" : "w-[1440px]",
              height === 900 ? "h-[900px]" : height === 720 ? "h-[720px]" : "h-[780px]",
            )}
            src={`iframe.html?id=designsystem-zibbyoverlay--playground&viewMode=story&args=startOpen:!true;scene:${scene}`}
            title={title}
          />
        </section>
      ))}
    </div>
  ),
};

interface PlaygroundArgs {
  /** Mock sections: A active, B split, D listening, E empty, needs header, compact. */
  scene: keyof typeof scenes;
  /** Off: starts closed — summon with the round button to see the flight into the header. */
  startOpen: boolean;
  dropActive: boolean;
}

export const Playground: StoryObj<PlaygroundArgs> = {
  args: { scene: "active", startOpen: false, dropActive: false },
  argTypes: { scene: { control: "select", options: Object.keys(scenes) } },
  render: ({ scene, startOpen, dropActive }) => (
    <Demo
      key={`${scene}:${startOpen}`}
      {...scenes[scene]}
      dropActive={dropActive}
      startOpen={startOpen}
    />
  ),
};
