// (2026-12-20, Astra's saves audit, "Save assist") An adventure creature's action with one printed save and nothing else read: offered as that
// save, its printed results on the card for the GM; one plain condition sentence applied by the card. Not a reaction's, not one at a later time.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { compileAbility } from "../src/compiler/index.js";

const texts = JSON.parse(fs.readFileSync(new URL("./fixtures/multi-save.json", import.meta.url)));
const adventure = { name: "Adventure Creature", items: [], _stats: { compendiumSource: "Compendium.pf2e.extinction-curse-bestiary.Actor.x" } };
const plan = (id, actor = adventure) => { const t = texts[id]; return compileAbility({ type: "action", name: t.name, system: { slug: null, actionType: { value: t.type }, actions: { value: t.actions }, traits: { value: t.traits }, description: { value: t.html } } }, { actor }); };

test("Join Us!: its DC 24 Will save offered, the revelry table left to the GM in the card's words", () => {
    const p = plan(124);
    assert.equal(p.assist, true);
    assert.deepEqual([p.resolution.check.statistic, p.resolution.check.against.value, p.resolution.check.basic], ["will", 24, false]);
    assert.ok(Object.values(p.resolution.outcomes).every((row) => !row.effects.length));
    assert.match(p.notes.join(" "), /GM applies[\s\S]*On a failed save, roll 1d6/);
    assert.equal(p.showNotes, true);
});

test("Remove Face and Flick Oil: one plain sentence of conditions, applied by degree; Flick Oil's area and recharge", () => {
    const face = plan(487);
    assert.equal(face.assist, false);
    assert.deepEqual([face.resolution.outcomes.failure.effects.map((e) => [e.slug, e.value]), face.resolution.outcomes.criticalFailure.effects.map((e) => [e.slug, e.value])], [[["frightened", 1]], [["frightened", 2]]]);
    const oil = plan(513);
    assert.deepEqual([oil.targeting.area, oil.trigger.recharge], [{ type: "cone", value: 30 }, { formula: "1d4", unit: "rounds" }]);
    assert.deepEqual(oil.resolution.outcomes.criticalFailure.effects.map((e) => [e.slug, e.value, e.duration.value, e.duration.unit]), [["clumsy", 2, 1, "minutes"], ["sickened", 2, 1, "minutes"]]);
});

test("left to the GM: a save at the end of each turn, one each day, a reaction's, and any rulebook creature's", () => {
    for (const id of [470, 284, 583]) assert.notEqual(plan(id)?.assist, true, texts[id].name);
    assert.notEqual(plan(124, { name: "Core", items: [], _stats: { compendiumSource: "Compendium.pf2e.pathfinder-monster-core.Actor.x" } })?.assist, true);
});
