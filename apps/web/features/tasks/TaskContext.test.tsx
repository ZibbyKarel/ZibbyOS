import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderWithProviders as render, screen } from "../../test/render";
import { NewTaskProvider, useNewTaskRedirect } from "./TaskContext";

vi.mock("./components/NewTaskSheet", () => ({
  NewTaskSheet: () => <div data-testid="new-task-sheet" />,
}));

function press(init: KeyboardEventInit, target: EventTarget = window) {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

const mount = () =>
  render(
    <NewTaskProvider>
      <div />
    </NewTaskProvider>,
  );
const sheet = () => screen.queryByTestId("new-task-sheet");

describe("NewTaskProvider hotkeys", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("Option+N opens the sheet (macOS dead key: key is not 'n') and prevents the default", () => {
    mount();
    const event = press({ altKey: true, code: "KeyN", key: "˜" });
    expect(sheet()).toBeInTheDocument();
    expect(event.defaultPrevented).toBe(true);
  });

  it("Option+N works while focus is in an input, without typing into it", () => {
    mount();
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    const event = press({ altKey: true, code: "KeyN", key: "˜" }, input);
    expect(sheet()).toBeInTheDocument();
    expect(event.defaultPrevented).toBe(true);
  });

  it("ignores Alt chords with Meta/Ctrl", () => {
    mount();
    press({ altKey: true, metaKey: true, code: "KeyN", key: "n" });
    press({ altKey: true, ctrlKey: true, code: "KeyN", key: "n" });
    expect(sheet()).toBeNull();
  });

  it("plain N toggles the sheet but is ignored while typing", () => {
    mount();
    const input = document.createElement("input");
    document.body.append(input);
    press({ key: "n" }, input);
    expect(sheet()).toBeNull();
    press({ key: "n" });
    expect(sheet()).toBeInTheDocument();
  });

  it("removes its listener on unmount", () => {
    const { unmount } = mount();
    unmount();
    press({ altKey: true, code: "KeyN", key: "˜" });
    expect(sheet()).toBeNull();
  });
});

describe("useNewTaskRedirect", () => {
  function Redirecting({ handler }: { handler: () => boolean }) {
    useNewTaskRedirect(handler);
    return null;
  }

  it("a redirect that takes the open keeps the sheet closed (Alt+N and N)", () => {
    const handler = vi.fn(() => true);
    render(
      <NewTaskProvider>
        <Redirecting handler={handler} />
      </NewTaskProvider>,
    );
    press({ altKey: true, code: "KeyN", key: "˜" });
    press({ key: "n" });
    expect(handler).toHaveBeenCalledTimes(2);
    expect(sheet()).toBeNull();
  });

  it("a redirect that declines falls through to the sheet", () => {
    render(
      <NewTaskProvider>
        <Redirecting handler={() => false} />
      </NewTaskProvider>,
    );
    press({ altKey: true, code: "KeyN", key: "˜" });
    expect(sheet()).toBeInTheDocument();
  });
});
