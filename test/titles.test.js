// Proper-case titles: the rule, every way a recipe is saved, and the migration of the ones already saved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { properTitle, beforeWrite } from "../server/recipe.js";

const CASES = [
  ["chicken and leek pie with mash", "Chicken and Leek Pie with Mash"],
  ["CHICKEN AND LEEK PIE WITH MASH", "Chicken and Leek Pie with Mash"],
  ["Caribbean-Style Chicken With Coconut Rice And Mango Salsa", "Caribbean-Style Chicken with Coconut Rice and Mango Salsa"],
  ["Turkey birria tacos with guacamole", "Turkey Birria Tacos with Guacamole"],
  ["with love: the cake of the year", "With Love: the Cake of the Year"],
  ["BBQ chicken in a bun", "BBQ Chicken in a Bun"],
  ["bbq ribs", "BBQ Ribs"],
  ["SMOKY BBQ RIBS", "Smoky BBQ Ribs"],
  ["Quick PB brownies (McVitie's base)", "Quick PB Brownies (McVitie's Base)"],
  ["toad-in-the-hole", "Toad-in-the-Hole"],
  ["mac 'n' cheese", "Mac 'n' Cheese"],
  ["millionaire's shortbread (reddit)", "Millionaire's Shortbread (Reddit)"],
  ["30-MINUTE CURRY WITH 100G PANEER", "30-Minute Curry with 100g Paneer"],
  ["pork & refried bean tacos", "Pork & Refried Bean Tacos"],
  ["crème brûlée / éclairs", "Crème Brûlée / Éclairs"],
];

test("titles are put in proper case, and stay that way", () => {
  for (const [typed, proper] of CASES) {
    assert.equal(properTitle(typed), proper);
    assert.equal(properTitle(proper), proper);
  }
});

test("every write puts the title in proper case", () => {
  const rec = beforeWrite({ title: "  LEMON DRIZZLE LOAF ", metadata: { category: "baking" } });
  assert.equal(rec.title, "Lemon Drizzle Loaf");
});

test("the migration changes saved titles the same way, and nothing else", async () => {
  const rows = CASES.map(([title]) => ({ title, saved: 0 }));
  const records = rows.map((row) => ({ row, getString: (k) => row[k], set: (k, v) => { row[k] = v; } }));
  let up;
  const source = readFileSync(new URL("../pocketbase/migrations/2_proper_titles.js", import.meta.url), "utf8");
  new Function("migrate", source)((f) => { up = f; });
  up({ findAllRecords: () => records, save: (r) => { r.row.saved++; } });
  assert.deepEqual(rows.map((r) => r.title), CASES.map(([, proper]) => proper));
  up({ findAllRecords: () => records, save: (r) => { r.row.saved++; } });
  assert.ok(rows.every((r) => r.saved <= 1));
});
