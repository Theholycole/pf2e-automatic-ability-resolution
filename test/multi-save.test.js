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

// (Ways review: a choice made before any roll — the damage type with its own save, traits and area; the defender's light and size; the use.)
test("Ekriathe's Breath: twelve ways, type × line/cone, each its own save, dice and printed traits", () => {
    const p = plan(26);
    assert.equal(p.builtin, "modes");
    assert.equal(p.modes.length, 12);
    const fire = p.modes.find((mode) => mode.name === "Fire, 30-foot cone (Reflex)").plan;
    assert.deepEqual([fire.resolution.check.statistic, fire.resolution.check.against.value, fire.resolution.check.traits, fire.targeting.area, fire.resolution.sharedDamage.components.map((c) => c.formula)], ["reflex", 25, ["fire"], { type: "cone", value: 30 }, ["8d6[fire]"]]);
    const spirit = p.modes.find((mode) => mode.name === "Spirit, 60-foot line (Will)").plan;
    assert.deepEqual(spirit.resolution.check.traits, ["spirit"]);
    const bludgeoning = p.modes.find((mode) => mode.name.startsWith("Bludgeoning, 60")).plan;
    assert.equal(bludgeoning.resolution.check.traits, undefined);
});

test("Light Reflection: the defender's light sets the DC; the garrison's 15-foot cone at 8 or fewer squares; a critical failure keeps full damage", () => {
    const garrison = plan(82);
    assert.deepEqual(garrison.modes.map((mode) => [mode.plan.resolution.check.against.value, mode.plan.targeting.area.value]), [[31, 30], [33, 30], [31, 15], [33, 15]]);
    assert.match(garrison.notes.join(" "), /darkness/);
    assert.deepEqual(plan(83).modes.map((mode) => mode.plan.targeting.area.value), [30, 30]);
    const critical = garrison.modes[0].plan.resolution.outcomes.criticalFailure.damage;
    assert.deepEqual([critical.mode, critical.shared.multiplier, critical.formulas[0].formula], ["mixed", 1, "5d6[persistent,fire]"]);
});

test("Heat Beam: first, second or third use this round — DC 20/16/12", () => {
    assert.deepEqual(plan(11).modes.map((mode) => mode.plan.resolution.check.against.value), [20, 16, 12]);
});

test("'As failure, but' with no shared damage on the failure: left as compiled (negative control)", () => {
    const html = "<p>The creature must attempt a @Check[reflex|dc:20] save.</p><p><strong>Success</strong> The creature is unaffected.</p><p><strong>Failure</strong> The creature takes @Damage[(2d6+5)[fire]] damage.</p><p><strong>Critical Failure</strong> As failure, but the creature is also @UUID[Compendium.pf2e.conditionitems.Item.Stunned]{Stunned 1}.</p>";
    const p = compileAbility({ type: "action", name: "Control", system: { slug: null, actionType: { value: "action" }, actions: { value: 1 }, traits: { value: [] }, description: { value: html } } });
    assert.notEqual(p.resolution.outcomes.criticalFailure.damage.mode, "mixed");
});
