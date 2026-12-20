// (2026-12-20, Astra's save-card audit.) Abilities whose second save depends on the first, stands beside it, comes at the source's next turn, or
// only with an open flame — from their installed PF2e 8.6.1 texts (test/fixtures/multi-save.json, by the audit's ids).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { compileAbility } from "../src/compiler/index.js";

const texts = JSON.parse(fs.readFileSync(new URL("./fixtures/multi-save.json", import.meta.url)));
const plan = (id) => { const t = texts[id]; return compileAbility({ type: "action", name: t.name, system: { slug: null, actionType: { value: t.type }, actions: { value: t.actions }, traits: { value: t.traits }, description: { value: t.html } } }); };
const slugs = (row) => row.effects.map((effect) => effect.slug);

test("Thin Ice: a failed Reflex leads to a basic Fortitude against the cold; nothing cold on the Reflex itself", () => {
    const { resolution: r } = plan(13);
    assert.equal(r.check.statistic, "reflex");
    for (const degree of ["criticalSuccess", "success", "failure", "criticalFailure"]) assert.equal(r.outcomes[degree].damage.mode, "none");
    const follow = r.outcomes.failure.followUps[0];
    assert.deepEqual([follow.check.statistic, follow.check.basic, follow.outcomes.criticalSuccess.damage.multiplier, follow.outcomes.failure.damage.multiplier], ["fortitude", true, 0, 1]);
    assert.equal(r.outcomes.success.followUps, undefined);
    assert.match(r.outcomes.criticalFailure.manualInstructions.join(" "), /holding their breath/);
});

test("Exploding Jar: 2 sonic always; Fortitude for deafened; Reflex for the glass only", () => {
    const { resolution: r } = plan(28);
    assert.deepEqual(r.outcomes.criticalSuccess.damage.sourceComponentIds, ["0"]);
    assert.deepEqual(slugs(r.outcomes.criticalSuccess), []);
    assert.deepEqual(slugs(r.outcomes.failure), ["deafened"]);
    const glass = r.outcomes.criticalSuccess.followUps[0];
    assert.deepEqual([glass.check.statistic, glass.check.against.value, glass.outcomes.failure.damage.sourceComponentIds], ["reflex", 20, ["1"]]);
});

test("Tendril Entanglement: grabbed at each degree's Escape DC; prone only on a failed Fortitude; no constrict damage now", () => {
    const { resolution: r } = plan(60);
    assert.deepEqual(slugs(r.outcomes.failure), ["grabbed"]);
    assert.deepEqual(["success", "failure", "criticalFailure"].map((degree) => r.outcomes[degree].effects[0].duration.escape.dc), [31, 36, 38]);
    assert.equal(r.outcomes.success.damage.mode, "none");
    const fort = r.outcomes.failure.followUps[0];
    assert.deepEqual([fort.check.statistic, fort.check.against.value, slugs(fort.outcomes.success), slugs(fort.outcomes.failure)], ["fortitude", 33, [], ["prone"]]);
});

test("Breath weapons: the drain is a delayed Fortitude at the source's next turn on failed rows; a mismatched save waits for the GM", () => {
    const linnorm = plan(31).resolution;
    assert.deepEqual(slugs(linnorm.outcomes.failure), []);
    assert.deepEqual(linnorm.outcomes.failure.noteEffects[0].delayedSave, { save: "fortitude", dc: 40, conditions: { failure: { slug: "drained", value: 1 }, criticalFailure: { slug: "drained", value: 2 } } });
    assert.equal(linnorm.outcomes.success.noteEffects, undefined);
    assert.equal(plan(38).resolution.outcomes.failure.noteEffects[0].delayedSave.conditions.failure.slug, "sickened");
    const soul = plan(69).resolution;
    assert.equal(soul.check.statistic, "will");
    assert.match(soul.outcomes.failure.noteEffects[0].delayedSave.gate, /Reflex/);
});

test("Pungent Cloud: two ways — without a flame no damage; with one a separate basic Reflex explosion", () => {
    const modes = plan(65);
    assert.equal(modes.builtin, "modes");
    const [without, flame] = modes.modes.map((mode) => mode.plan.resolution);
    assert.equal(without.sharedDamage, null);
    assert.deepEqual(slugs(without.outcomes.failure), ["sickened"]);
    assert.equal(without.outcomes.failure.followUps, undefined);
    assert.deepEqual([flame.outcomes.criticalSuccess.followUps[0].check.statistic, flame.outcomes.criticalSuccess.followUps[0].check.against.value], ["reflex", 45]);
});

test("Roar: basic Fortitude for the sonic; an independent Will for the fear", () => {
    const { resolution: r } = plan(78);
    assert.deepEqual([r.check.statistic, r.check.basic, r.outcomes.criticalSuccess.damage.multiplier], ["fortitude", true, 0]);
    const will = r.outcomes.criticalSuccess.followUps[0];
    assert.equal(will.check.statistic, "will");
    assert.deepEqual(will.outcomes.failure.effects.map((effect) => [effect.slug, effect.value]), [["frightened", 2]]);
    assert.deepEqual(will.outcomes.criticalSuccess.effects, []);
    assert.equal(will.outcomes.criticalFailure.effects.find((effect) => effect.slug === "deafened").duration.valueRoll, "1d6");
});
