#!/usr/bin/env node
/**
 * Claims checker runner for effect-identity.
 * Defaults to checking the TMLR submission manuscript and appendices.
 */
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..", "..");
const tmlrDir = resolve(root, "docs", "research", "tmlr");
const checkerScript = resolve(root, "docs", "research", "aij", "tools", "check-claims.mjs");

const env = {
  ...process.env,
  CLAIMS_ROOT: process.env.CLAIMS_ROOT || tmlrDir,
  CLAIMS_MODE: process.env.CLAIMS_MODE || "tmlr",
};

const res = spawnSync(process.execPath, [checkerScript, ...process.argv.slice(2)], {
  stdio: "inherit",
  env,
});

process.exit(res.status ?? 0);
