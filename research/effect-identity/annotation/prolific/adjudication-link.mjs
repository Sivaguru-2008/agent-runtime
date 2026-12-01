#!/usr/bin/env node
/**
 * Build the adjudicator's study link from the Channel H ingest.
 *
 *   node src/experiments/annotation.js --ingest --channel H      (first, with the 3 annotators)
 *   node annotation/prolific/adjudication-link.mjs --site <https://.../index.html>
 *
 * Reads results/human_annotation_channelH.json, takes every item routed to
 * adjudication that has no adjudicated label yet, and prints the URL to give
 * Prolific as the adjudication study's URL. Votes are passed as unordered
 * counts (letters sorted), so the adjudicator cannot tell who voted what.
 */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const base = resolve(here, "..", "..");
const i = process.argv.indexOf("--site");
const site = i > 0 ? process.argv[i + 1] : null;
if (!site || !/^(https:\/\/|http:\/\/localhost[:/])/.test(site)) throw new Error("--site must be the https URL where index.html is hosted (http://localhost only for testing)");

const j = process.argv.indexOf("--results");
const resultsPath = j > 0 ? resolve(process.cwd(), process.argv[j + 1]) : resolve(base, "results", "human_annotation_channelH.json");
const res = JSON.parse(readFileSync(resultsPath, "utf8"));
if (res.status && res.status !== "OK" && !res.needAdjudication) throw new Error(`Channel H ingest is ${res.status}: ${res.reason ?? ""}`);
const letter = { SAME: "S", DIFF: "D", UNSURE: "U" };
const open = (res.needAdjudication ?? []).filter((a) => !a.adjudicated);
if (!open.length) { console.log("No items need adjudication. Nothing to run."); process.exit(0); }
const items = open.map((a) => `${a.item}:${a.votes.map((v) => letter[v] ?? "U").sort().join("")}`).join(",");
const url = `${site}?role=adjudicator&items=${items}`;
console.log(`${open.length} item(s) need adjudication (adjudication rate ${(100 * res.adjudicationRate.value).toFixed(1)}%).`);
console.log(`\nAdjudication study URL (Prolific appends PROLIFIC_PID, STUDY_ID and SESSION_ID itself):\n${url}`);
