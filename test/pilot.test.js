// (2026-12-20, Astra's saves audit, Pilot rows) Luminous Pattern, Rebuild and Medic! from their installed texts (test/fixtures/multi-save.json).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { compileAbility } from "../src/compiler/index.js";

const texts = JSON.parse(fs.readFileSync(new URL("./fixtures/multi-save.json", import.meta.url)));
const plan = (id) => { const t = texts[id]; return compileAbility({ type: "action", name: t.name, system: { slug: null, actionType: { value: t.type }, actions: { value: t.actions }, traits: { value: t.traits }, description: { value: t.html } } }); };

test("Luminous Pattern: a 20-foot emanation, DC 16 Will negates; dazzled for 1 minute on a failure", () => {
    const p = plan(530);
    assert.deepEqual([p.targeting.area, p.resolution.check.statistic, p.resolution.check.against.value, p.resolution.check.basic], [{ type: "emanation", value: 20 }, "will", 16, false]);
    assert.deepEqual(p.resolution.outcomes.success.effects, []);
    assert.deepEqual(p.resolution.outcomes.failure.effects.map((e) => [e.slug, e.duration.value, e.duration.unit]), [["dazzled", 1, "minutes"]]);
});

test("Rebuild: heals itself 8d6, only once the GM confirms the rubble", () => {
    const p = plan(186);
    assert.deepEqual([p.targeting.target, p.resolution.native.healing.components[0].formula, p.confirmRequires], ["self", "8d6", true]);
    assert.match(p.requires, /rock or rubble/);
});

test("Medic!: an adjacent creature heals 5d8+20; immune for a day only after the healing lands", () => {
    const p = plan(228);
    assert.deepEqual(p.resolution.check, { roll: "automatic" });
    assert.deepEqual(p.resolution.outcomes.success.effects, [{ kind: "heal", formula: "5d8+20" }]);
    assert.deepEqual([p.trigger.immunity.duration, p.trigger.immunity.afterHeal], [{ value: 1, unit: "days" }, true]);
});

test("Blood Draining Bites: a success halves the piercing only; a failure takes both and drained 1 — no doubling", () => {
    const r = plan(528).resolution;
    assert.deepEqual(r.sharedDamage.components.map((c) => c.formula), ["1d6[piercing]", "1d6[persistent,bleed]"]);
    assert.deepEqual([r.outcomes.success.damage.multiplier, r.outcomes.success.damage.sourceComponentIds, r.outcomes.criticalSuccess.damage.multiplier], [0.5, ["0"], 0.5]);
    assert.deepEqual([r.outcomes.criticalFailure.damage.multiplier, r.outcomes.criticalFailure.damage.sourceComponentIds, r.outcomes.failure.effects[0].slug], [1, ["0", "1"], "drained"]);
});

test("Umbral Veil: Will 23 negates; blinded 1 round, 1 minute on a critical failure; greater darkvision a GM note", () => {
    const p = plan(534);
    const blind = (degree) => p.resolution.outcomes[degree].effects.map((e) => [e.slug, e.duration.value, e.duration.unit]);
    assert.deepEqual([blind("failure"), blind("criticalFailure"), blind("success")], [[["blinded", 1, "rounds"]], [["blinded", 1, "minutes"]], []]);
    assert.match(p.requires, /successful melee Strike/);
    assert.match(p.notes.join(" "), /greater darkvision/);
});

test("Destructive Croak: one 4d6 sonic roll, no save; frightened adds twice its value; boggards left out", () => {
    const p = plan(541);
    assert.deepEqual([p.resolution.check, p.exceptTrait, p.resolution.outcomes.success.extraByCondition], [{ roll: "automatic" }, "boggard", { slug: "frightened", times: 2, type: "sonic" }]);
    assert.deepEqual(p.trigger.recharge, { formula: "1d4", unit: "rounds" });
});

// (Reactions: compiled with their creature, as on its sheet.)
const reaction = (id) => { const t = texts[id]; const actor = { name: t.actor, type: "npc", system: { traits: { value: [] } } }; return compileAbility({ type: "action", name: t.name, actor, system: { slug: null, actionType: { value: t.type }, actions: { value: t.actions }, traits: { value: t.traits }, description: { value: t.html } } }, { actor }); };

test("Slime Squirt: hit by a slashing or piercing melee Strike, the attacker takes 2d10 acid, no save", () => {
    const p = reaction(570);
    assert.deepEqual([p.trigger.event, p.trigger.melee, p.trigger.damageTypes, p.resolution.check, p.targeting.target], ["hit-by", true, ["slashing", "piercing"], { roll: "automatic" }, "the triggering creature"]);
});

test("Internal Furnace: an adjacent hit, 5d8 persistent fire, DC 37 Reflex negates", () => {
    const p = reaction(100);
    assert.deepEqual([p.trigger.melee, p.trigger.damageTypes], [undefined, ["physical"]]);
    assert.deepEqual([p.trigger.event, p.trigger.within, p.resolution.check.statistic, p.resolution.check.against.value, p.resolution.sharedDamage.components[0].formula], ["hit-by", 5, "reflex", 37, "5d8[persistent,fire]"]);
    assert.deepEqual([p.resolution.outcomes.success.damage.multiplier, p.resolution.outcomes.failure.damage.multiplier], [0, 1]);
});

test("Bolster the Wounded: as its turn ends, hurt, it heals itself 5d10; the threshold cap a GM note", () => {
    const p = reaction(467);
    assert.deepEqual([p.trigger.event, p.trigger.wounded, p.targeting.target, p.resolution.native.healing.components[0].formula], ["own-turn-end", true, "self", "5d10"]);
    assert.match(p.notes.join(" "), /threshold/);
    assert.equal(p.capAtThreshold, true);
});

test("Lizard Frill: armed for the first sharp edge hit before its next turn; Will 14, frightened 1 or 2", () => {
    const p = plan(560);
    assert.deepEqual(p.trigger.nextHit, { strike: "sharp edge", until: "own-turn-start" });
    assert.match(p.requires, /lizard shape/);
    assert.deepEqual([p.resolution.check.statistic, p.resolution.check.against.value, p.resolution.outcomes.failure.effects[0].value, p.resolution.outcomes.criticalFailure.effects[0].value, p.resolution.outcomes.success.effects.length], ["will", 14, 1, 2, 0]);
});

test("staged saves say what each is against, from its own failure; nested ways too", () => {
    const labels = (p) => [p.resolution.check.purpose, ...new Set(Object.values(p.resolution.outcomes).flatMap((row) => (row.followUps ?? []).map((follow) => follow.check.purpose)))];
    assert.deepEqual(labels(plan(28)), ["against sonic damage and being deafened", "against piercing"]);
    assert.deepEqual(labels(plan(13)), ["to avoid falling into the freezing water", "against cold"]);
    assert.deepEqual(labels(plan(60)), ["to avoid being grabbed", "to stay standing"]);
    assert.deepEqual(labels(plan(78)), ["against sonic", "to avoid being frightened and being deafened"]);
    assert.deepEqual(labels(plan(65).modes[1].plan), ["to avoid being sickened", "against fire and poison"]);
});
