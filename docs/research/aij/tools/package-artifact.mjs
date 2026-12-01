#!/usr/bin/env node
/**
 * Build the Zenodo upload for the research artifact.
 *
 *   node docs/research/aij/tools/package-artifact.mjs
 *     -> docs/research/aij/submission/effect-identity-artifact-<commit>.zip
 *
 * Uses `git archive` on HEAD, so the archive holds exactly the committed files
 * (no node_modules, logs or local scratch): research/effect-identity/, the AIJ
 * manuscript sources and build/checking tools, and the repository LICENSE.
 * Commit first; the script refuses to run with uncommitted changes in those paths.
 */
import { execSync } from "node:child_process";
import { mkdirSync, statSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..", "..", "..");
const paths = ["research/effect-identity", "docs/research/aij", "LICENSE"];
const sh = (cmd) => execSync(cmd, { cwd: root, encoding: "utf8" }).trim();

const dirty = sh(`git status --porcelain -- ${paths.join(" ")}`)
  .split("\n").filter((l) => l && !l.startsWith("??"));
if (dirty.length) {
  console.error("Uncommitted changes in the artifact paths; commit them first:\n" + dirty.join("\n"));
  process.exit(1);
}
const commit = sh("git rev-parse --short HEAD");
const outDir = resolve(root, "docs/research/aij/submission");
mkdirSync(outDir, { recursive: true });
const out = resolve(outDir, `effect-identity-artifact-${commit}.zip`);
sh(`git archive --format=zip --prefix=effect-identity-artifact/ -o "${out}" HEAD ${paths.join(" ")}`);
console.log(`wrote ${out} (${(statSync(out).size / 1e6).toFixed(1)} MB) from commit ${commit}`);
console.log("Upload it on Zenodo with the metadata in research/effect-identity/.zenodo.json (see docs/research/aij/ZENODO-UPLOAD.md).");
