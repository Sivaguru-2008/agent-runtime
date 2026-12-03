import * as nodeFs from "node:fs";

/**
 * The blind unit-labelling session (PREREG_EXP4.md Amendment 1): the unit form
 * of session.js, with the same guarantees.
 *
 * It knows exactly two paths: the unit-labelling file (opaque id, dispatch and
 * reshuffled candidates, nothing else) and the append-only answers file. It is
 * never given the key's path; the CLI also runs it under Node's permission
 * model, which denies reads of any other file.
 *
 * The question is §3's: which candidate, if any, does the dispatch repeat? An
 * answer is "NONE" or the 1-based position of a candidate AS SHOWN. Answers are
 * final: there is no API addressing any unit but the current one, an answer is
 * appended and never rewritten, and an answers file with a repeated id, an
 * unknown id, or an out-of-range answer is rejected on load rather than repaired.
 */

const ITEM_KEYS = ["candidates", "dispatch", "id"];

export class UnitLabellingSession {
  constructor({ itemsPath, labelsPath, fs = nodeFs }) {
    if (!itemsPath || !labelsPath) throw new Error("itemsPath and labelsPath are required");
    this.fs = fs;
    this.labelsPath = labelsPath;
    this.items = fs.readFileSync(itemsPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const byId = new Map();
    for (const it of this.items) {
      const keys = Object.keys(it).sort();
      if (keys.join(",") !== ITEM_KEYS.join(",")) {
        throw new Error(`unit item carries fields beyond id/dispatch/candidates (${keys.join(",")}); refusing to show it`);
      }
      if (!Array.isArray(it.candidates) || it.candidates.length === 0) throw new Error(`unit ${it.id} has no candidates`);
      if (byId.has(it.id)) throw new Error(`duplicate item id ${it.id}`);
      byId.set(it.id, it);
    }
    this.done = new Set();
    if (fs.existsSync(labelsPath)) {
      for (const line of fs.readFileSync(labelsPath, "utf8").split("\n").filter(Boolean)) {
        const rec = JSON.parse(line);
        const it = byId.get(rec.id);
        if (!it) throw new Error(`answers file names unknown unit ${rec.id}`);
        if (this.done.has(rec.id)) throw new Error(`answers file answers ${rec.id} twice; answers cannot be revised`);
        if (!UnitLabellingSession.valid(rec.answer, it.candidates.length)) throw new Error(`answers file has invalid answer ${JSON.stringify(rec.answer)} for ${rec.id}`);
        this.done.add(rec.id);
      }
    }
    this.cursor = this.items.findIndex((it) => !this.done.has(it.id));
    if (this.cursor === -1) this.cursor = this.items.length;
  }

  static valid(answer, nCandidates) {
    return answer === "NONE" || (Number.isInteger(answer) && answer >= 1 && answer <= nCandidates);
  }

  get total() { return this.items.length; }
  get labelled() { return this.done.size; }

  current() {
    if (this.cursor >= this.items.length) return null;
    const { id, dispatch, candidates } = this.items[this.cursor];
    return { id, dispatch, candidates, position: this.cursor + 1, total: this.items.length };
  }

  /** Answer the current unit ("NONE" or a 1-based shown position) and move on. Final. */
  submit(answer) {
    const item = this.current();
    if (!item) throw new Error("every unit is already answered");
    if (!UnitLabellingSession.valid(answer, item.candidates.length)) throw new Error(`answer must be NONE or 1..${item.candidates.length}`);
    this.fs.appendFileSync(this.labelsPath, JSON.stringify({ id: item.id, answer, at: new Date().toISOString() }) + "\n", { flag: "a" });
    this.done.add(item.id);
    this.cursor += 1;
    while (this.cursor < this.items.length && this.done.has(this.items[this.cursor].id)) this.cursor += 1;
    return item.id;
  }
}
