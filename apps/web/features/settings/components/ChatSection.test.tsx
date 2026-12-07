import { renderSettings as render, screen } from "../testing/renderSettings";
import cs from "../../../i18n/messages/cs.json";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type SystemConfig, SystemConfigSchema } from "@zibby/contracts";
import { TextAreaFieldTestId, TextInputFieldTestId } from "@zibby/design-system";
import { ChatSection, ChatSectionTestId } from "./ChatSection";

let config: SystemConfig = SystemConfigSchema.parse({});
const setConfig = vi.fn();

vi.mock("../../system/queries", () => ({ useSystemConfigQuery: () => ({ data: config }) }));
vi.mock("../../system/mutations", () => ({
  useSetSystemConfigMutation: () => ({ mutate: setConfig, isPending: false }),
}));

beforeEach(() => {
  setConfig.mockReset();
  config = SystemConfigSchema.parse({});
});

describe("ChatSection", () => {
  it("defaults to the jarvis persona selected", () => {
    render(<ChatSection />);
    expect(
      screen.getByRole("radio", { name: new RegExp(cs.settings.chat.persona.jarvis) }),
    ).toBeChecked();
  });

  it("picking a persona PUTs the whole config with only chatPersona changed", async () => {
    render(<ChatSection />);
    await userEvent.click(
      screen.getByRole("radio", { name: new RegExp(cs.settings.chat.persona.concise) }),
    );
    expect(setConfig).toHaveBeenCalledWith({ body: { ...config, chatPersona: "concise" } });
  });

  describe("custom personalities (todo-23)", () => {
    const pirate = { id: "custom-abc", name: "Pirát", prompt: "Mluv jako pirát." };

    it("adding a personality saves it into customPersonas", async () => {
      vi.spyOn(Date, "now").mockReturnValue(36 ** 3);
      render(<ChatSection />);
      await userEvent.click(screen.getByTestId(ChatSectionTestId.Add));
      await userEvent.type(screen.getByTestId(TextInputFieldTestId.Control), "Pirát");
      await userEvent.type(screen.getByTestId(TextAreaFieldTestId.Control), "Mluv jako pirát.");
      await userEvent.click(screen.getByTestId(ChatSectionTestId.Save));
      expect(setConfig).toHaveBeenCalledWith({
        body: { ...config, customPersonas: [{ ...pirate, id: "custom-1000" }] },
      });
      vi.restoreAllMocks();
    });

    it("lists a custom personality as a selectable card", async () => {
      config = SystemConfigSchema.parse({ customPersonas: [pirate] });
      render(<ChatSection />);
      await userEvent.click(screen.getByRole("radio", { name: /Pirát/ }));
      expect(setConfig).toHaveBeenCalledWith({ body: { ...config, chatPersona: "custom-abc" } });
    });

    it("names the edit and delete buttons after the persona", () => {
      config = SystemConfigSchema.parse({ customPersonas: [pirate] });
      render(<ChatSection />);
      expect(screen.getByTestId(ChatSectionTestId.Edit)).toHaveAccessibleName(
        `${cs.settings.chat.persona.edit} Pirát`,
      );
      expect(screen.getByTestId(ChatSectionTestId.Delete)).toHaveAccessibleName(
        `${cs.settings.chat.persona.delete} Pirát`,
      );
    });

    it("editing a personality changes its prompt", async () => {
      config = SystemConfigSchema.parse({ customPersonas: [pirate] });
      render(<ChatSection />);
      await userEvent.click(screen.getByTestId(ChatSectionTestId.Edit));
      const prompt = screen.getByTestId(TextAreaFieldTestId.Control);
      await userEvent.clear(prompt);
      await userEvent.type(prompt, "Arr.");
      await userEvent.click(screen.getByTestId(ChatSectionTestId.Save));
      expect(setConfig).toHaveBeenCalledWith({
        body: { ...config, customPersonas: [{ ...pirate, prompt: "Arr." }] },
      });
    });

    it("deleting the active personality removes it and falls back to jarvis", async () => {
      config = SystemConfigSchema.parse({ chatPersona: "custom-abc", customPersonas: [pirate] });
      render(<ChatSection />);
      await userEvent.click(screen.getByTestId(ChatSectionTestId.Delete));
      expect(setConfig).not.toHaveBeenCalled();
      await userEvent.click(screen.getByTestId(ChatSectionTestId.ConfirmDelete));
      expect(setConfig).toHaveBeenCalledWith({
        body: { ...config, chatPersona: "jarvis", customPersonas: [] },
      });
    });

    it("deleting an inactive personality keeps the current persona", async () => {
      config = SystemConfigSchema.parse({ chatPersona: "formal", customPersonas: [pirate] });
      render(<ChatSection />);
      await userEvent.click(screen.getByTestId(ChatSectionTestId.Delete));
      await userEvent.click(screen.getByTestId(ChatSectionTestId.ConfirmDelete));
      expect(setConfig).toHaveBeenCalledWith({
        body: { ...config, chatPersona: "formal", customPersonas: [] },
      });
    });
  });
});
