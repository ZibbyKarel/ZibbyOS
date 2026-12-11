import { apiClient } from "../../../state/api";
import { makeInvalidatingMutation } from "../../../state/makeInvalidatingMutation";
import { getMcpServersQueryKey } from "../queries/useMcpServersQuery";

/**
 * Health-check an MCP server (`POST /api/mcp-servers/:id/probe`, operator token) —
 * only ever on an explicit "Check now". Refreshes the `mcp-servers` family so the
 * detail page re-reads `lastProbe`.
 */
export const useProbeMcpServerMutation = makeInvalidatingMutation(
  apiClient.mcpServers.probeMcpServer.useMutation,
  getMcpServersQueryKey,
);
