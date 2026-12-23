import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const dotEnvPath = path.join(repoRoot, ".env");

const childEnv = { ...process.env };
if (fs.existsSync(dotEnvPath)) {
  for (const rawLine of fs.readFileSync(dotEnvPath, "utf8").split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    const existing = childEnv[key];
    const isStaleForeignDb =
      (key === "DATABASE_URL" || key === "MIGRATE_DATABASE_URL") &&
      typeof existing === "string" &&
      (existing.includes("schooltracs") || existing.includes(":3307"));
    if (!existing || isStaleForeignDb) {
      childEnv[key] = val;
    }
  }
}

const [cmd, ...args] = process.argv.slice(2);
if (!cmd) {
  console.error("Usage: node scripts/run-with-env.mjs <command> [args...]");
  process.exit(1);
}

const isWinNpm = process.platform === "win32" && (cmd === "npm" || cmd === "npx");
const resolvedCmd = isWinNpm ? `${cmd}.cmd` : cmd;

const child = spawn(resolvedCmd, args, {
  cwd: repoRoot,
  env: childEnv,
  stdio: "inherit",
  shell: isWinNpm,
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
