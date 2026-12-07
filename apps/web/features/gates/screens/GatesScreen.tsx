"use client";

import { Container } from "@zibby/design-system";
import { GateRulesSection } from "../components/GateRulesSection";

/**
 * `/governance/gates` — a read-only overview of the gate rules (deny / ask / notify / allow ×
 * global + projects). The system rules are set in Autonomy levels (`/governance/autonomy`).
 */
export function GatesScreen() {
  return (
    <Container padding={["300", "350"]}>
      <GateRulesSection />
    </Container>
  );
}
