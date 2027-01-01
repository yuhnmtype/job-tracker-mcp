import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { loadConfig } from "./config.ts";
import { defaultCvDir } from "./cv/output.ts";
import { defaultDocDir } from "./cv/store.ts";
import { loadProfile } from "./profile/load.ts";
import { loadRules } from "./rules/load.ts";
import { createServer } from "./server.ts";
import { openStore } from "./sheets/stores.ts";
import { todayLondon } from "./tracker/dates.ts";
import { VERSION } from "./version.ts";

const config = loadConfig();
const deps = {
  // Never throws: with no tracker, or a broken one, only the tracker tools report it; the other tools work.
  port: openStore(config),
  config,
  loadRules: () => loadRules(),
  loadProfile: () => loadProfile(),
  cvDir: () => defaultCvDir(),
  docDir: () => defaultDocDir(),
  today: () => todayLondon(),
  generator: `job-tracker MCP v${VERSION}`,
};

void serveStdio(() => createServer(deps));
// stdout is the protocol channel: log to stderr only.
console.error("job-tracker MCP server running on stdio");
