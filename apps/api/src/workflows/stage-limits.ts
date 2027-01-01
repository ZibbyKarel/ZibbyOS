/**
 * TODO 9: `MCP_TOOL_TIMEOUT` for every stage. Measured on claude 2.1.322: the default
 * already held a 150 s tool call, but an Opus advisor on high thinking can take longer,
 * so it is pinned explicitly; the advisor's own spawn timeout sits below it.
 */
export const STAGE_MCP_TOOL_TIMEOUT_MS = 30 * 60 * 1000;
