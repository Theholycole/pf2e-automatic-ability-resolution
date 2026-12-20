// (2026-12-20, saves audit "Position" family part 2) Reaction saves on the creature that set them off (Snatch Up, Cloying Pull, Tangling Kelp),
// Hundred Deadly Feet's venom, Drill Deeper after its drill hit.
import test from "node:test";
import assert from "node:assert/strict";

const { compileAbility } = await import("../src/compiler/index.js");
const { readReactionTrigger } = await import("../src/compiler/monster.js");
const reaction = (name, html) => compileAbility({ type: "action", name, system: { slug: null, actionType: { value: "reaction" }, actions: { value: null }, traits: { value: [] }, description: { value: html }, rules: [] }, actor: { name: "M", items: [] } }, { actor: { name: "M", items: [] }, pack: "pfs-season-5-bestiary" });
const rows = (plan) => ["criticalSuccess", "success", "failure", "criticalFailure"].map((degree) => plan.resolution.outcomes[degree]);

test("triggers: moving away from it in its reach; a melee attack with a bludgeoning or slashing weapon", () => {
    assert.deepEqual(readReactionTrigger("A creature within the alapolo's reach attempts to move away from the alapolo"), { event: "provoke", reaction: true, triggers: ["leave"], within: "reach", away: true });
    assert.deepEqual(readReactionTrigger("A creature attempts a melee attack against a zombie grindylow with a bludgeoning or slashing weapon"), { event: "attacked", reaction: true, melee: true, weapon: true, damageTypes: ["bludgeoning", "slashing"] });
    assert.equal(readReactionTrigger("A creature attempts to move away from the alapolo"), null);
});

test("Snatch Up: 1d6 on a failure, the throw the GM's; Cloying Pull: the stop the GM's; Tangling Kelp: −10 Speeds until removed", () => {
    const snatch = reaction("Snatch Up", "<p><strong>Trigger</strong> A creature leaves the swarm's space</p><hr /><p><strong>Effect</strong> The creature must attempt a @Check[fortitude|dc:18] save to escape the swarm's space or they are picked up and thrown 5 feet, taking @Damage[1d6[bludgeoning]] damage.</p>");
    assert.deepEqual([snatch.trigger.within, snatch.targeting.target, rows(snatch).map((row) => row.damage.formulas?.[0]?.formula ?? null)], [0, "the triggering creature", [null, null, "1d6[bludgeoning]", "1d6[bludgeoning]"]]);
    const pull = reaction("Cloying Pull", "<p><strong>Trigger</strong> A creature within the alapolo's reach attempts to move away from the alapolo</p><hr /><p><strong>Effect</strong> The triggering creature must succeed at a @Check[reflex|dc:36] save or its movement ends before it leaves the alopolo's reach.</p>");
    assert.deepEqual(rows(pull).map((row) => (row.manualInstructions ?? []).length), [0, 0, 1, 1]);
    const kelp = reaction("Tangling Kelp", "<p><strong>Trigger</strong> A creature attempts a melee attack against a zombie grindylow with a bludgeoning or slashing weapon</p><hr /><p><strong>Effect</strong> The creature must succeed at a @Check[reflex|dc:15] saving throw or become tangled in the kelp, giving the creature a -10 circumstance penalty to its Speeds until it spends a manipulate action to remove the kelp.</p>");
    assert.deepEqual(rows(kelp).map((row) => row.modifiers?.[0]?.value ?? 0), [0, 0, -10, -10]);
});

test("Drill Deeper: after its hand drill hit, 1d8 piercing whatever the save, bleed on a failure", () => {
    const actor = { name: "Nils", items: [] };
    const drill = compileAbility({ type: "action", name: "Drill Deeper", system: { slug: null, actionType: { value: "action" }, actions: { value: 1 }, traits: { value: ["manipulate"] }, rules: [], description: { value: "<p><strong>Requirements</strong> Nils Kelveken hit a creature with a hand drill Strike with his previous action</p>\n<hr />\n<p><strong>Effect</strong> Nils grabs the drill and twists, drilling deeper into the victim. He automatically deals @Damage[1d8[piercing]] damage, and the creature being drilled into must succeed at a @Check[fortitude|dc:22] save to avoid taking an additional @Damage[1d6[bleed]] (@Damage[2d6[bleed]] on a critical failure).</p>" } }, actor }, { actor, pack: "malevolence-bestiary" });
    assert.deepEqual(drill.trigger.followUp.strike, "hand drill");
    assert.deepEqual(rows(drill).map((row) => row.damage.formulas.map((f) => f.formula)), [["1d8[piercing]"], ["1d8[piercing]"], ["1d8[piercing]", "1d6[bleed]"], ["1d8[piercing]", "2d6[bleed]"]]);
});
