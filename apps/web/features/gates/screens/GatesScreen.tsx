"use client";

import { Container } from "@zibby/design-system";
import { GateRulesSection } from "../components/GateRulesSection";

/** `/governance/gates` — the gate rules matrix (deny / ask / notify / allow × global + projects). */
export function GatesScreen() {
  return (
    <Container padding={["300", "350"]}>
      <GateRulesSection />
    </Container>
  );
}
