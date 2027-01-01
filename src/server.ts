import { McpServer } from "@modelcontextprotocol/server";
import { registerAddApplication } from "./tools/addApplication.ts";
import { registerBuildCv } from "./tools/buildCv.ts";
import { registerBuildLetter } from "./tools/buildLetter.ts";
import { registerCheckRedFlags } from "./tools/checkRedFlags.ts";
import { registerDocuments } from "./tools/documents.ts";
import { registerGetProfile } from "./tools/getProfile.ts";
import { registerListApplications } from "./tools/listApplications.ts";
import { registerListTriage } from "./tools/listTriage.ts";
import { registerListFollowups } from "./tools/listFollowups.ts";
import { registerMatchProfile } from "./tools/matchProfile.ts";
import { registerMarkApplied } from "./tools/markApplied.ts";
import { registerRankPostings } from "./tools/rankPostings.ts";
import { registerUpdateStatus } from "./tools/updateStatus.ts";
import type { Deps } from "./tools/shared.ts";
import { VERSION } from "./version.ts";

export function createServer(deps: Deps): McpServer {
  const server = new McpServer({ name: "job-tracker", version: VERSION });
  registerGetProfile(server, deps);
  registerMatchProfile(server, deps);
  registerBuildCv(server, deps);
  registerBuildLetter(server, deps);
  registerDocuments(server, deps);
  registerCheckRedFlags(server, deps);
  registerRankPostings(server, deps);
  registerAddApplication(server, deps);
  registerMarkApplied(server, deps);
  registerUpdateStatus(server, deps);
  registerListFollowups(server, deps);
  registerListApplications(server, deps);
  registerListTriage(server, deps);
  return server;
}
