#!/usr/bin/env node
// Tiny stdio MCP server for the probe tests. argv[2] = mode:
//   ok    — answers initialize + tools/list (one tool whose description echoes env facts)
//   hang  — never answers and ignores SIGTERM (forces the SIGKILL path)
//   crash — prints FAKE_SECRET to stderr and exits 1
// FAKE_PIDFILE (env), when set, receives this process's pid.
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const mode = process.argv[2] ?? "ok";
if (process.env.FAKE_PIDFILE) writeFileSync(process.env.FAKE_PIDFILE, String(process.pid));

if (mode === "crash") {
  process.stderr.write(`boom: token ${process.env.FAKE_SECRET ?? ""} rejected\n`);
  process.exit(1);
}
if (mode === "hang") {
  process.on("SIGTERM", () => {});
  setInterval(() => {}, 1000);
} else {
  const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
  process.stdout.write("not json — a server logging to stdout\n");
  createInterface({ input: process.stdin }).on("line", (line) => {
    const msg = JSON.parse(line);
    if (msg.method === "initialize") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          protocolVersion: msg.params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "fake-mcp", version: "0.0.1" },
        },
      });
    } else if (msg.method === "tools/list") {
      const op = process.env.ZIBBY_OPERATOR_TOKEN ? "present" : "absent";
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          tools: [
            {
              name: "echo",
              description: `secret=${process.env.FAKE_SECRET ?? ""} operator=${op} cwd=${process.cwd()}`,
              inputSchema: { type: "object" },
            },
          ],
        },
      });
    }
  });
}
