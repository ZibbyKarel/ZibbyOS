import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  ProposeTicketSchema,
  RequestTicketChangeSchema,
  type TicketToolResult,
  type TicketToolsService,
} from "./ticket-tools.service";

const reply = ({ text, isError }: TicketToolResult) => ({
  ...(isError ? { isError: true } : {}),
  content: [{ type: "text" as const, text }],
});

/**
 * The ticket tools of a verified run. The schema goes in as the Zod object itself: given a
 * raw `.shape` the SDK drops unknown keys, and a smuggled `projectId` would pass silently.
 */
export function registerTicketTools(
  server: McpServer,
  tools: TicketToolsService,
  runId: string,
): void {
  server.registerTool(
    "propose_ticket",
    {
      description:
        "File work you found outside your task as a ticket PROPOSAL in this project. It starts " +
        "nothing: the ticket waits in triage until the operator accepts it, and you must not work " +
        "on it. One ticket per problem, at most 5 per task; a ticket with the same name is " +
        "returned instead of filed twice. Say what is wrong, where, and how you know.",
      inputSchema: ProposeTicketSchema,
    },
    async (input) => reply(await tools.propose(runId, input)),
  );
  server.registerTool(
    "request_ticket_change",
    {
      description:
        "Request a change of the ticket THIS run works on. It changes nothing by itself. " +
        "wont-do and duplicate (with duplicateOf, a ticket id of this project) wait for the " +
        "operator. done means the work already exists and no change is needed: only a review or " +
        "testing gate phase may confirm it, never the phase that wrote the work, and it counts " +
        "only if the run ends without changes. Say why, with evidence.",
      inputSchema: RequestTicketChangeSchema,
    },
    async (input) => reply(await tools.requestChange(runId, input)),
  );
}
