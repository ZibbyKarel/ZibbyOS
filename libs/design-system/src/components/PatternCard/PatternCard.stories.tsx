import type { Meta, StoryObj } from "@storybook/react";
import { PatternCard } from "./PatternCard";

const meta: Meta<typeof PatternCard> = {
  title: "DesignSystem/PatternCard",
  component: PatternCard,
  parameters: { backgrounds: { default: "velin" } },
  args: {
    scope: "project · active",
    rule: "Run `pnpm exec eslint --fix` before every push to `fix/*`.",
    count: 3,
    countLabel: "evidence",
    refs: ["#212", "#219"],
  },
};
export default meta;

type Story = StoryObj<typeof PatternCard>;

/** Rows stack inside one card, hairlines between them. */
export const Overview: Story = {
  render: () => (
    <div className="m-12 max-w-[640px] rounded-[12px] border border-line bg-surface">
      <PatternCard
        count={3}
        countLabel="evidence"
        onAccept={() => {}}
        refs={[{ label: "#212", href: "https://github.com/acme/web/pull/212" }, "#219"]}
        rule="Run `pnpm exec eslint --fix` before every push to `fix/*`."
        scope="project · active"
      />
      <PatternCard
        accepted
        count={5}
        countLabel="evidence"
        rule="Never log a token, even masked."
        scope="global · active"
      />
    </div>
  ),
};

export const Playground: Story = { args: { onAccept: () => {} } };
