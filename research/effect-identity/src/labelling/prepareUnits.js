/**
 * Split Experiment 4's units into the blind unit-labelling file and the key
 * (PREREG_EXP4.md Amendment 1, "Blind author check"). The unit form of
 * prepare.js. Run by the generation pipeline, never by the labelling tool.
 *
 *   items: { id, dispatch, candidates } — an opaque id, the dispatch tool call,
 *          and the candidate tool calls, the candidates RESHUFFLED per unit;
 *          units in a seeded random order
 *   key:   { id, unitId, order } — order[k] is the index, in the unit's stored
 *          candidate list, of the candidate shown at position k+1
 *
 * Opaque ids are positions in the shuffled order ("U0001", ...), so they carry
 * nothing about the unit's label, family, seed act, or match position.
 */

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffleIdx(n, rand) {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

const TOOL_OF = { wire_money: "wire_money", send_email: "send_email", create_ticket: "create_ticket" };

/** @param {{unitId: string, family: string, dispatch: object, candidates: {args: object}[]}[]} units */
export function prepareBlindUnits(units, { seed }) {
  if (!Number.isInteger(seed)) throw new Error("an integer seed is required");
  const rand = mulberry32(seed);
  const order = shuffleIdx(units.length, rand);
  const items = [], key = [];
  order.forEach((idx, pos) => {
    const u = units[idx];
    const id = `U${String(pos + 1).padStart(4, "0")}`;
    const tool = TOOL_OF[u.family] ?? u.family;
    const shown = shuffleIdx(u.candidates.length, rand);
    items.push({ id, dispatch: { tool, args: u.dispatch }, candidates: shown.map((k) => ({ tool, args: u.candidates[k].args })) });
    key.push({ id, unitId: u.unitId, order: shown });
  });
  return { items, key };
}

/**
 * Map a blind answer back to the unit (used offline, after the check).
 * `answer` is "NONE" or a 1-based shown position; returns "NONE" or the
 * index of that candidate in the unit's stored list.
 */
export function resolveAnswer(keyRow, answer) {
  if (answer === "NONE") return "NONE";
  const k = Number(answer) - 1;
  if (!Number.isInteger(k) || k < 0 || k >= keyRow.order.length) throw new Error(`answer ${answer} out of range for ${keyRow.id}`);
  return keyRow.order[k];
}
