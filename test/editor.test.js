// The manual editor's form <-> recipe conversion, taken from the page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const page = readFileSync(new URL("../public/nibble.html", import.meta.url), "utf8");
const block = page.split("/* editor-model:start")[1].split("/* editor-model:end */")[0];
const { toDraft, fromDraft } = new Function(`${block.slice(block.indexOf("*/") + 2)}; return { toDraft, fromDraft };`)();

const components = [{ name: "Filling", ingredients: [{ qty: 2, qty_max: 3, item: "bananas", note: "very ripe" }, { qty: 0.0625, unit: "tsp", item: "salt" }, { item: "olive oil" }],
  steps: [{ text: "Warm it.", timer_seconds: 20, timer_label: "Warm" }, { text: "Bake.", temp_c: 180, wait_min_minutes: 30, wait_max_minutes: 60, cue: "Golden" }] }];

test("saving an untouched recipe changes nothing", () => {
  assert.deepEqual(fromDraft(toDraft(components)), components);
});

test("typed amounts and timers are read", () => {
  const d = toDraft(components);
  d[0].ingredients[0].amount = "1 ½";
  d[0].ingredients[1].amount = "1/2 to 1";
  d[0].steps[0].timer = "5";
  const [c] = fromDraft(d);
  assert.deepEqual([c.ingredients[0].qty, c.ingredients[0].qty_max, c.ingredients[1].qty, c.ingredients[1].qty_max, c.steps[0].timer_seconds], [1.5, undefined, 0.5, 1, 300]);
});

test("empty rows are dropped, half-filled ones are refused", () => {
  const d = toDraft(components);
  d[0].ingredients.push({ amount: "", unit: "", item: "", note: "" });
  assert.equal(fromDraft(d)[0].ingredients.length, 3);
  d[0].ingredients[3].amount = "2";
  assert.throws(() => fromDraft(d), /Filling, ingredient 4/);
  d[0].ingredients[3] = { amount: "a few", unit: "", item: "dates", note: "" };
  assert.throws(() => fromDraft(d), /amount should be a number/);
  assert.throws(() => fromDraft([{ name: "", ingredients: [], steps: [] }]), /at least one/);
});
