/**
 * ROUTE-MAP §3's `/system/settings/<section>` tabs — a static list, not a query
 * (settings sections are code, not data). Kept in sync by hand with ZB-11 as it
 * lands each section's real screen; a section here that ZB-11 hasn't shipped yet
 * still resolves (`/system/settings/<section>` 404s until then, same posture as
 * every other freshly-added-route cast elsewhere in the app).
 */
export const SETTINGS_SECTIONS = ["general", "access", "ai-engines", "runtime", "status"] as const;

export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number];

/** The `/governance/gates` page: a read-only rules overview (one matrix; rules are set in Autonomy levels). */
export const GATE_SECTIONS = ["global"] as const;

export type GateSectionId = (typeof GATE_SECTIONS)[number];
