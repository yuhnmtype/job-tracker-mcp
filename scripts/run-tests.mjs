// Cross-platform test runner. `node --test test/*.test.ts` relies on shell glob expansion,
// which cmd.exe and PowerShell do not do, so the files are listed here instead.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const testDir = join(root, "test");
const files = readdirSync(testDir)
  .filter((name) => name.endsWith(".test.ts"))
  .sort()
  .map((name) => join(testDir, name));

if (files.length === 0) {
  console.error("No test files found in", testDir);
  process.exit(1);
}

const result = spawnSync(process.execPath, ["--import", "tsx", "--test", ...files], { stdio: "inherit", cwd: root });
process.exit(result.status ?? 1);
