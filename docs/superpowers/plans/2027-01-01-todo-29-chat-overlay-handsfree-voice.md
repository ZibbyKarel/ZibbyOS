# Continuous Hands-free Listening + Stop-Reading Square Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In hands-free mode, the Zibby overlay starts listening by itself and keeps listening (re-arms on its own after every utterance and after every spoken reply), so the operator never has to press Space again. When the voice is on and Zibby is reading a reply, a stop square next to the "Hlas zapnutý" toggle cuts the reading off.

**Architecture:** Everything sits in the web feature `apps/web/features/zibby/`. `useZibbyVoice` gets an auto-listen loop: a re-arm effect starts a session whenever hands-free is on, the overlay is open, no session is running, Zibby is not speaking and there is no error. `speak()` gets permission to pause a _passive_ hands-free session (no speech heard yet) so replies are still read aloud. The echo guard stays: the mic engine is off while TTS plays, and the loop turns it back on without a keypress. The footer gets a `ZibbyIconButton icon="stop"` that is shown while `speaking` and calls `voice.interrupt()`. There are no API or contract changes.

**Tech Stack:** React 19, Next.js 15, next-intl, vitest + Testing Library, `@zibby/design-system`.

**Spec:** docs/superpowers/specs/2027-01-01-todo-29.md

## Global Constraints

- pnpm only. Validate each changed file with `pnpm exec prettier --write <file>` and `pnpm exec eslint --fix <file>`. Run only its test file: `pnpm exec vitest run <path> --project web`.
- `apps/web` composes UI only from `@zibby/design-system`. No Tailwind classes of its own, no inline `style`, no `any`.
- UI copy goes through next-intl. Add each new key to both `apps/web/i18n/messages/cs.json` and `en.json`.
- Spec item 29 (verbatim): "poslouchání zapnout hned a nikdy ho nevypínat, ani když systém odpovídá … konverzace má být plynulá."
- Spec item 30 (verbatim): "pokud je hlas zapnutý a zibby něco čte tak musím mít možnost ho přes čtvereček zastavit. čtvereček dáme k čudlíku „hlas zapnutý“".

## Current state (verified in code)

- Item 29 is not done. `ZibbyHost.tsx:177` and `docs/api/chat.md:838` say outright: "Hands-free does NOT re-arm the mic after Zibby finishes speaking — listening is always an explicit act." `useZibbyVoice.startTalk` is the only entry point. `finish()` goes back to `idle` and nothing restarts it. `speak()` returns early when `session.phase !== "idle"`. The echo-guard effect (`speakingNow && phase !== "idle" → cancelTalk()`) switches the mic off while a reply is read.
- Item 30 is not done. `ZibbyOverlayFooter` renders only the mode `OptionToggle`, the `ZibbyFooterToggle` (voice on/off) and the pause slider. `voice.interrupt()` exists and stops both speakd playback and manual read-aloud (`stopAudioPlayback` when `latest.speaking`). The DS already has an icon named `stop` and `ZibbyIconButton` (sizes `md|sm|xs`).
- The pre-existing plan files the TODO refers to do not exist. This plan is based on the code only.

## Rulings

- Ruling: keep the mic engine off while TTS plays (echo guard) and re-arm automatically `REARM_DELAY_MS = 250` ms after speaking ends. There is no barge-in during playback. — Why: the Web Speech path has no acoustic echo cancellation, so a live mic would transcribe Zibby's own voice and send it as a message (an endless loop). Seen from the operator, listening still "never turns off", because nothing has to be pressed. — Cost if wrong: if the operator wants to talk over Zibby mid-reply, a follow-up adds AEC-based barge-in. The stop square (item 30) and Space already interrupt.
- Ruling: while a turn is thinking or streaming, listening stays live (that is "když systém odpovídá" before TTS starts). A new utterance is sent as usual and the chat engine queues it. — Why: this is exactly what the operator asked for. — Cost if wrong: an extra queued message, which is visible and removable in the queue.
- Ruling: `speak()` in hands-free pauses a listening session only when it is _passive_ (`!hasSpeech && finalText === ""`). If the operator is mid-utterance, the reply is not read (as today). — Why: never speak over the operator. — Cost if wrong: a reply is occasionally only shown, not read. It remains readable via per-message read-aloud.
- Ruling: `cancelTalk` ("Zahodit" / Esc) in hands-free discards the current words and the loop re-arms. The loop stops only when the operator switches to "Drž" (which cancels the live session), closes the overlay, or hits an error (`mic-denied`/`unavailable`). After an error, an explicit press restarts it. — Why: "nikdy ho nevypínat". Stopping on an error prevents a retry storm against a denied mic. — Cost if wrong: an operator who wants a "pause listening" control gets one later as a footer toggle.
- Ruling: the orb shows `listen` in hands-free only once speech is heard (new `voice.hearing`). A passive session lets the underlying state show (think/work/speak/needs/ready). — Why: with the mic always on, `listen` (priority 3 in `deriveOrbState`) would otherwise hide "thinking" forever. The voice dock still says "Poslouchám". — Cost if wrong: a one-line revert in the host.
- Ruling: while hands-free listens, the composer stays hidden behind the voice dock (unchanged behaviour of `voiceDock`). To type, the operator switches to "Drž". — Why: no new layout work, and hands-free means talking. — Cost if wrong: a follow-up TODO to show a compact composer under the dock.
- Ruling: the stop square is a `ZibbyIconButton icon="stop" size="xs"` placed right after the voice toggle. It is rendered only when `speaking && !muted && !voiceUnavailable`. Its label is cs "Zastavit čtení" / en "Stop reading". — Why: this is what the spec asks for, and the DS already has the primitive, so no DS change is needed. — Cost if wrong: copy or placement tweak only.

## Review Focus

- Switching ptt→handsfree while the overlay is open must start listening at once. Switching back to ptt must stop it (no orphan session). Covered in Task 1 tests.
- A reply that arrives while the operator is mid-sentence in hands-free must not be read over them, and the session must not be cut. Covered in Task 1 (`speak` with `hasSpeech`).
- A mic-denied error must not cause an endless restart loop. Covered in Task 1 (no re-arm after error).
- Muted in hands-free: there is no TTS, so the loop never pauses. After an utterance it re-arms straight away. Covered in Task 1.
- The stop square must not show when voice is off or unavailable, even if a manual read-aloud is playing. Covered in Task 3 footer tests.

## File Structure

- Modify `apps/web/features/zibby/voice/useZibbyVoice.ts`: add the auto-listen loop, `hearing`, the `speak` pause rule and the `setMode` cancel.
- Modify `apps/web/features/zibby/voice/useZibbyVoice.test.tsx`: rewrite the hands-free describe block and add loop tests.
- Modify `apps/web/features/zibby/ZibbyHost.tsx`: orb `listening` input, the stop-square wiring and the JSDoc.
- Modify `apps/web/features/zibby/ZibbyHost.test.tsx`: add `hearing` to `makeVoice`, an orb test and a stop-square test.
- Modify `apps/web/features/zibby/footer/ZibbyOverlayFooter.tsx` and its `.test.tsx`: the stop square.
- Modify `apps/web/i18n/messages/cs.json` and `en.json`: `zibby.footer.stopSpeaking`.
- Modify `docs/api/chat.md:835-839`: the voice paragraph.

---

### Task 1: Auto-listen loop in `useZibbyVoice`

**Files:**

- Modify: `apps/web/features/zibby/voice/useZibbyVoice.ts`
- Test: `apps/web/features/zibby/voice/useZibbyVoice.test.tsx`

**Interfaces:**

- Produces: `ZibbyVoice.hearing: boolean`. It is true while the current session has heard speech (the session's `hasSpeech`, mirrored to state), and false when idle.
- Produces: `export const REARM_DELAY_MS = 250;` the delay after speaking ends (or after a session goes idle) before hands-free re-arms.
- Behaviour contract (consumed by Task 2):
  - In hands-free, a session starts automatically when `enabled && mode === "handsfree" && supported && error === null && phase === "idle" && !speakingNow`, `REARM_DELAY_MS` after those conditions become true. Status-pending is handled by the existing deferred start.
  - `setMode("ptt")` while a session is live calls `cancelTalk()`.
  - `speak()` is allowed while `phase === "listening"` if `mode === "handsfree"` and the session is passive (`!hasSpeech && finalText === ""`). It calls `cancelTalk()` first, then speaks as today.

- [ ] **Step 1: Rewrite the hands-free tests and add the loop tests (failing)**

In `describe("useZibbyVoice — hands-free")`, the existing four tests call `startTalk()`/`pressTalk()` after `setMode("handsfree")`. With auto-start that call would _end_ the session. Replace the explicit start with `await tick(REARM_DELAY_MS)` and keep their assertions. The last test becomes "a press while listening ends it manually": after `await tick(REARM_DELAY_MS + 1000)` and `onFinal("dlouhé diktování")`, `pressTalk()` leads to `onUtterance("dlouhé diktování")` after `FLUSH_GRACE_MS`. Then add:

````ts
it("starts listening on its own when hands-free is switched on", async () => {
  const { result } = setup();
  act(() => result.current.setMode("handsfree"));
  await tick(REARM_DELAY_MS);
  expect(result.current.listening).toBe(true);
  expect(speech.start).toHaveBeenCalledTimes(1);
});

it("starts listening on open when hands-free is the stored mode", async () => {
  window.localStorage.setItem(ZIBBY_VOICE_MODE_KEY, "handsfree");
  const { result, rerender } = setup({ enabled: false });
  await tick(REARM_DELAY_MS);
  expect(result.current.listening).toBe(false);
  rerender({ enabled: true });
  await tick(REARM_DELAY_MS);
  expect(result.current.listening).toBe(true);
});

```ts
it("re-arms after an utterance is sent", async () => {
  // setMode handsfree, tick REARM; onFinal("ahoj"); pressTalk(); tick(FLUSH_GRACE_MS)
  expect(onUtterance).toHaveBeenCalledWith("ahoj");
  await tick(REARM_DELAY_MS);
  expect(result.current.listening).toBe(true);
  expect(speech.start).toHaveBeenCalledTimes(2);
});

it("pauses a passive session to read the reply, then re-arms when it ends", async () => {
  // setMode handsfree, tick REARM → listening
  act(() => result.current.speak("m1", "Hotovo."));
  await tick(0);
  expect(result.current.listening).toBe(false);
  expect(speech.stop).toHaveBeenCalled();
  expect(audio.play).toHaveBeenCalledTimes(1);
  act(() => audio.settle?.("ended"));
  await tick(REARM_DELAY_MS);
  expect(result.current.speaking).toBe(false);
  expect(result.current.listening).toBe(true);
});

it("does not read a reply over an operator who is mid-sentence", async () => {
  // setMode handsfree, tick REARM; onFinal("počkej"); speak("m1","Ahoj."); tick(0)
  expect(synth).not.toHaveBeenCalled();
  expect(result.current.listening).toBe(true);
  expect(result.current.hearing).toBe(true);
});

it("muted: keeps listening straight through a completed reply", async () => {
  // setMuted(true), setMode handsfree, tick REARM; speak("m1","Ahoj."); tick(0)
  expect(result.current.listening).toBe(true);
});

it("does not re-arm after a mic-denied error", async () => {
  // setMode handsfree, tick REARM; act(() => opts.speech?.onError("mic-denied")); tick(REARM_DELAY_MS * 4)
  expect(result.current.error).toBe("mic-denied");
  expect(result.current.listening).toBe(false);
  expect(speech.start).toHaveBeenCalledTimes(1);
});

it("discarding re-arms; switching to push-to-talk stops listening", async () => {
  // setMode handsfree, tick REARM; cancelTalk(); tick(REARM) → listening true, speech.start ×2
  act(() => result.current.setMode("ptt"));
  await tick(REARM_DELAY_MS);
  expect(result.current.listening).toBe(false);
});

it("closing the overlay stops the loop; reopening restarts it", async () => {
  // setMode handsfree, tick REARM; rerender({enabled:false}); tick(REARM) → listening false
  // rerender({enabled:true}); tick(REARM) → listening true
});
````

Import `REARM_DELAY_MS` from `./useZibbyVoice`. Note that `setup` already returns `rerender`. The PTT, recorder, echo-guard and teardown blocks stay unchanged and must keep passing. In PTT mode, "does not speak over the operator" and "a read-aloud starting mid-listen switches the mic off" keep their current meaning.

- [ ] **Step 2: Run to verify the new tests fail**

Run: `pnpm exec vitest run apps/web/features/zibby/voice/useZibbyVoice.test.tsx --project web`
Expected: the new hands-free tests FAIL (listening stays false, `REARM_DELAY_MS` / `hearing` undefined).

- [ ] **Step 3: Implement in `useZibbyVoice.ts`**

- Add `REARM_DELAY_MS`. Add a `hearing` state: set it true where `s.hasSpeech` becomes true (`handleFinal`, the silence tick), and false in `resetTranscript` / at `startTalk`. Return `hearing: phase !== "idle" && hearing`.
- Re-arm effect, declared after the echo-guard effect: when the conditions in Interfaces hold, `setTimeout(() => startTalk(), REARM_DELAY_MS)`, with the timeout cleared in the effect cleanup. Deps: `enabled, mode, supported, error, phase, speakingNow, startTalk`. `startTalk` already interrupts and clears errors, but it is not reached with an error because the effect gates on `error === null`.
- `setMode`: if `next === "ptt"` and `session.current.phase !== "idle"`, call `cancelTalk()`. Declare `setMode` after `cancelTalk`, or go through a ref.
- `speak`: replace `if (session.current.phase !== "idle") return;` with: idle, or go on; otherwise if `L.mode === "handsfree" && s.phase === "listening" && !s.hasSpeech && !s.finalText`, then `cancelTalk()` and go on; otherwise return. `cancelTalk` must be reachable from `speak` (a ref, or reorder so `speak` depends on it).
- Update the hook JSDoc "Echo guard" paragraph: in hands-free the mic re-arms automatically after a reply ends.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm exec vitest run apps/web/features/zibby/voice/useZibbyVoice.test.tsx --project web`
Expected: all tests PASS. Then run prettier and eslint on both files.

- [ ] **Step 5: Commit**

```bash
git add apps/web/features/zibby/voice/useZibbyVoice.ts apps/web/features/zibby/voice/useZibbyVoice.test.tsx
git commit -m "feat(web): hands-free keeps listening — auto-start and re-arm after every turn"
```

---

### Task 2: Host wiring: orb state in passive hands-free, and docs

**Files:**

- Modify: `apps/web/features/zibby/ZibbyHost.tsx` (the `deriveOrbState` call around line 630; the JSDoc at lines 174-178)
- Modify: `docs/api/chat.md:835-839`
- Test: `apps/web/features/zibby/ZibbyHost.test.tsx`

**Interfaces:**

- Consumes: `ZibbyVoice.hearing` (Task 1).

- [ ] **Step 1: Failing test**

In `makeVoice`, add `hearing: false`. New test:

```ts
it("hands-free listening without speech lets the orb show thinking; speech shows listen", async () => {
  voice = makeVoice({ mode: "handsfree", listening: true, hearing: false });
  renderHost();
  await openOverlay();
  await waitFor(() => expect(live.orbState).toBe("ready"));
  // rerender with hearing: true (same rerender pattern as the PTT-button test)
  await waitFor(() => expect(live.orbState).toBe("listen"));
});
```

- [ ] **Step 2: Run it, and expect it to FAIL** (the orb is `listen` in both cases)

Run: `pnpm exec vitest run apps/web/features/zibby/ZibbyHost.test.tsx --project web`

- [ ] **Step 3: Implement**

Pass `listening: voice.listening && (voice.mode === "ptt" || voice.hearing)` to `deriveOrbState`. Leave `orbStateTone(orbState, voice.listening)` and the `voiceDock` condition as they are. Replace the JSDoc sentence "Hands-free does NOT re-arm the mic … explicit act." with: "Hands-free listens continuously: it starts when the overlay opens in hands-free and re-arms after every utterance and after every spoken reply (the mic is off only while Zibby speaks). Switching to push-to-talk or closing the overlay stops it." In `docs/api/chat.md`, replace "Hands-free never re-arms the mic after Zibby speaks." with the same meaning in one sentence, and add: "While voice is on and a reply is being read, a stop square beside the voice toggle cuts it off."

- [ ] **Step 4: Run and expect PASS.** Run prettier and eslint on `ZibbyHost.tsx`, the test, and `chat.md` (prettier only).

- [ ] **Step 5: Commit**

```bash
git add apps/web/features/zibby/ZibbyHost.tsx apps/web/features/zibby/ZibbyHost.test.tsx docs/api/chat.md
git commit -m "feat(web): orb shows the turn state while hands-free listens passively"
```

---

### Task 3: Stop square next to "Hlas zapnutý"

**Files:**

- Modify: `apps/web/features/zibby/footer/ZibbyOverlayFooter.tsx`
- Modify: `apps/web/features/zibby/ZibbyHost.tsx` (the `footer={…}` prop, around line 808)
- Modify: `apps/web/i18n/messages/cs.json`, `en.json` (`zibby.footer`)
- Test: `apps/web/features/zibby/footer/ZibbyOverlayFooter.test.tsx`, `apps/web/features/zibby/ZibbyHost.test.tsx`

**Interfaces:**

- Produces: `ZibbyOverlayFooterProps.speaking?: boolean` (default `false`) and `onStopSpeaking?: () => void`. Also `ZibbyOverlayFooterTestId.StopSpeaking = "zibby-overlay-footer-stop-speaking"`.
- Consumes: `voice.speaking` and `voice.interrupt()` (they already exist).

- [ ] **Step 1: Failing footer tests** (new `describe("ZibbyOverlayFooter stop square")`)

```ts
it("shows a labelled stop square while Zibby reads and calls onStopSpeaking", async () => {
  const onStop = vi.fn();
  renderWithProviders(<ZibbyOverlayFooter mode="ptt" muted={false} onModeChange={vi.fn()} onMutedChange={vi.fn()} speaking onStopSpeaking={onStop} />);
  const stop = screen.getByTestId(ZibbyOverlayFooterTestId.StopSpeaking);
  expect(stop).toHaveAccessibleName("Zastavit čtení");
  fireEvent.click(stop);
  expect(onStop).toHaveBeenCalledTimes(1);
});
it("is absent when not speaking, when muted, or when voice is unavailable", () => {
  // three renders: speaking=false; speaking+muted; speaking+voiceUnavailable → queryByTestId(...) null
});
```

`ZibbyIconButton` sets its own `data-testid`. Check that a passed `data-testid` overrides it (`{...rest}` is spread last, so it does). Host test:

```ts
it("the footer stop square interrupts the reading", async () => {
  voice = makeVoice({ speaking: true });
  renderHost();
  await openOverlay();
  await userEvent.setup().click(screen.getByTestId(ZibbyOverlayFooterTestId.StopSpeaking));
  expect(voice.interrupt).toHaveBeenCalledTimes(1);
});
```

- [ ] **Step 2: Run both test files, and expect the new tests to FAIL.**

Run: `pnpm exec vitest run apps/web/features/zibby/footer/ZibbyOverlayFooter.test.tsx apps/web/features/zibby/ZibbyHost.test.tsx --project web`

- [ ] **Step 3: Implement**

In the footer `start` fragment, right after `ZibbyFooterToggle`: when `speaking && !muted && !voiceUnavailable`, render `<ZibbyIconButton data-testid={ZibbyOverlayFooterTestId.StopSpeaking} icon="stop" label={t("footer.stopSpeaking")} onClick={onStopSpeaking} size="xs" />`. Add i18n `"stopSpeaking": "Zastavit čtení"` (cs) and `"Stop reading"` (en) under `zibby.footer`. In the host, pass `speaking={voice.speaking}` and `onStopSpeaking={() => void voice.interrupt()}`. After the stop, hands-free re-arms through Task 1's loop, with no extra code.

- [ ] **Step 4: Run and expect PASS.** Run prettier and eslint on the changed files (prettier only for the JSON).

- [ ] **Step 5: Commit**

```bash
git add apps/web/features/zibby/footer apps/web/features/zibby/ZibbyHost.tsx apps/web/features/zibby/ZibbyHost.test.tsx apps/web/i18n/messages/cs.json apps/web/i18n/messages/en.json
git commit -m "feat(web): stop square beside the voice toggle cuts off a reply being read"
```

---

### Task 4: Hand-off checks

- [ ] Run `pnpm exec vitest run apps/web/features/zibby --project web`. Expected: all pass.
- [ ] Run `pnpm check:types`. Expected: no errors. Other `makeVoice`-like fixtures that type `ZibbyVoice` need `hearing` too: `git grep -n "speakLevel: 0" apps/web`, and add `hearing: false` where it is missing.
- [ ] `graphify update .`

## Out of scope

- Barge-in (talking over TTS with echo cancellation). See Rulings.
- A "pause listening" control in hands-free.
- Showing the composer under the voice dock during continuous listening.
- Manual verification in the packaged desktop app with a real mic. Leave it to the operator.
