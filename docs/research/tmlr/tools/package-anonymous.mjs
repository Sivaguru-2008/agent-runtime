#!/usr/bin/env node
/**
 * Build the anonymous supplementary-material zip for TMLR (double-blind).
 *
 *   node docs/research/tmlr/tools/package-anonymous.mjs
 *     -> docs/research/tmlr/submission/supplementary-code-anonymous.zip
 *
 * Contents: research/effect-identity at HEAD (committed files only, via git
 * archive), minus the citation metadata that names the author, with an
 * anonymous MIT licence. The script refuses to write the zip if any file still
 * contains an identifying string, and refuses to run with uncommitted changes
 * in research/effect-identity.
 */
import { execSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { resolve, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..", "..", "..");
const sh = (cmd, cwd = root) => execSync(cmd, { cwd, encoding: "utf8" }).trim();
// Windows' bsdtar reads drive-letter paths and writes zip (-a); GNU tar from Git
// Bash would read "C:" as a remote host. Elsewhere, plain tar is bsdtar or GNU.
const TAR = process.platform === "win32" ? `"${resolve(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")}"` : "tar";

const dirty = sh("git status --porcelain -- research/effect-identity").split("\n").filter((l) => l && !l.startsWith("??"));
if (dirty.length) { console.error("Commit research/effect-identity first:\n" + dirty.join("\n")); process.exit(1); }

const work = resolve(tmpdir(), `eia-anon-${Date.now()}`);
mkdirSync(work, { recursive: true });
const tarPath = resolve(work, "src.tar");
sh(`git archive --format=tar -o "${tarPath}" HEAD research/effect-identity`);
sh(`${TAR} -xf "${tarPath.replace(/\\/g, "/")}" -C "${work.replace(/\\/g, "/")}"`);
rmSync(tarPath);
const pkg = resolve(work, "research", "effect-identity");

for (const f of ["CITATION.cff", ".zenodo.json"]) rmSync(resolve(pkg, f), { force: true });
writeFileSync(resolve(pkg, "LICENSE"), `MIT License

Copyright (c) 2026 Anonymous authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`);

const BAD = [/sivaguru/i, /sivagurumurugan/i, /github\.com\/Sivaguru/i, /AgentRuntime/, /agent-runtime/i, /Chennai/i, /OneDrive/i];
const walk = (d) => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const hits = [];
for (const f of walk(pkg)) {
  const buf = readFileSync(f);
  if (buf.includes(0)) continue; // binary
  const t = buf.toString("utf8");
  for (const re of BAD) if (re.test(t)) { hits.push(`${relative(pkg, f)}: ${re}`); break; }
}
if (hits.length) {
  console.error("Identifying strings remain; not packaging:\n" + hits.map((h) => "  " + h).join("\n"));
  rmSync(work, { recursive: true, force: true });
  process.exit(1);
}

const outDir = resolve(root, "docs/research/tmlr/submission");
mkdirSync(outDir, { recursive: true });
const out = resolve(outDir, "supplementary-code-anonymous.zip");
if (existsSync(out)) rmSync(out);
sh(`${TAR} -a -cf "${out}" -C "${resolve(work, "research").replace(/\\/g, "/")}" effect-identity`);
rmSync(work, { recursive: true, force: true });
console.log(`wrote ${out} (${(statSync(out).size / 1e6).toFixed(1)} MB); identity scan clean`);
