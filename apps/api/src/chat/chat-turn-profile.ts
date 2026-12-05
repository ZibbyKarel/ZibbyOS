/**
 * How a chat turn is run. `interactive` = the operator's own composer (web/desktop): a
 * terminal-like session, ungated, no timeouts. `remote` = everything else (operator
 * channel, briefing sink, handoff): hooks disabled, gated, timeouts kept.
 */
export type ChatTurnProfile = "interactive" | "remote";

/** Fail closed: a caller that does not say otherwise gets the gated profile. */
export const DEFAULT_TURN_PROFILE: ChatTurnProfile = "remote";
