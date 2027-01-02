"use client";

import type { BlackboardAuthor } from "@zibby/contracts";
import { useTranslations } from "next-intl";
import { phaseName } from "../../workflows/components/WorkflowEditor/PhaseCard";

/** "agent · phase", "operator" or "system". */
export function useAuthorLabel(): (author: BlackboardAuthor) => string {
  const t = useTranslations("blackboard.author");
  return (author) => {
    if (author.kind !== "agent") return t(author.kind);
    return [author.agentId, author.phaseId && phaseName(author.phaseId)]
      .filter(Boolean)
      .join(" · ");
  };
}
