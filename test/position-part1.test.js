// (2026-12-20, saves audit "Position" family part 1) Inexorable March and Trample written other ways; Gulping Charge; actions on the creature
// a monster holds — its damage, or its one save with the results the GM's.
import test from "node:test";
import assert from "node:assert/strict";

const { compileAbility } = await import("../src/compiler/index.js");
const melee = (name, damage, type) => ({ type: "melee", name, system: { damageRolls: { a: { damage, damageType: type } } } });
const action = (name, html, items = []) => {
    const actor = { name: "Monster", items };
    return [{ type: "action", name, system: { slug: null, actionType: { value: "action" }, actions: { value: 1 }, traits: { value: [] }, description: { value: html }, rules: [] }, actor }, { actor, pack: "pfs-season-3-bestiary" }];
};
const play = (name, html, items) => { const [item, options] = action(name, html, items); return compileAbility(item, options); };

test("Inexorable March: 'takes damage equal to that dealt by the golem's fist Strike', 'blade Strike.', 'Cursebreaker's fist'", () => {
    const fist = [melee("Fist", "2d10+11", "bludgeoning")];
    const a = play("Inexorable March", "<p>The golem Strides up to its Speed, pushing back each creature whose space it moves into and damaging them if they try to stop its movement. A creature can bar the way by succeeding at a @Check[fortitude|dc:36] save. On a critical success, the resisting creature takes no damage; otherwise, it takes damage equal to that dealt by the golem's fist Strike</p>", fist);
    assert.deepEqual([a.resolution.check.against.value, a.resolution.sharedDamage.components.map((c) => c.formula)], [36, ["(2d10+11)[bludgeoning]"]]);
    // (Recheck 37: only a critical success avoids the damage.)
    assert.deepEqual(["criticalSuccess", "success", "failure", "criticalFailure"].map((degree) => a.resolution.outcomes[degree].damage.multiplier ?? 0), [0, 1, 1, 1]);
    const b = play("Inexorable March", "<p>@Check[fortitude|dc:32|traits:damaging-effect]</p><p>On a critical success, the resisting creature takes no damage; otherwise it is damaged as if hit by Cursebreaker's fist.</p><p>The golem Strides up to its Speed, pushing back each creature whose space it moves into and damaging them if they try to stop its movement. A creature can attempt to bar the way by succeeding at a Fortitude save.</p>", fist);
    assert.equal(b.resolution.check.against.value, 32);
    const c = play("Inexorable March", "<p>The guillotine golem Strides up to its Speed, pushing back each creature whose space it moves into and damaging them if they try to stop its movement. A creature can attempt to bar the way by succeeding at a @Check[fortitude|dc:44] save. On a critical success, the resisting creature takes no damage; otherwise, it is damaged as if hit by the golem's blade Strike.</p>", [melee("Blade", "3d12+15", "slashing")]);
    assert.deepEqual(c.resolution.sharedDamage.components.map((x) => x.formula), ["(3d12+15)[slashing]"]);
});

test("Trample with 'the damage of the headbutt Strike'; Gulping Charge's body Strike", () => {
    const t = play("Trample", "<p>Princess Sunset Strides up to double its Speed and can move through the spaces of creatures of size Small or smaller, Trampling each creature whose space it enters. Princess Sunset can attempt to Trample the same creature only once in a single use of Trample. The monster deals the damage of the headbutt Strike, but trampled creatures can attempt a basic Reflex save at @Check[reflex|dc:14|basic]</p><p>@Localize[PF2E.NPC.Abilities.Glossary.Trample]</p>", [melee("Headbutt", "1d8+2", "bludgeoning")]);
    assert.deepEqual([t.targeting.trample.size, t.resolution.check.basic, t.resolution.sharedDamage.components.map((x) => x.formula)], ["small", true, ["(1d8+2)[bludgeoning]"]]);
    const g = play("Gulping Charge", "<p>The gluttonworm Strides up to double its Speed and can move through the spaces of Large or smaller creatures, gulping each creature whose space the worm enters and attempting a body Strike against each of them.</p><p>The gluttonworm can use this Strike on each creature only once in a single use of Gulping Charge. Creatures can attempt a @Check[reflex|dc:41|basic] save against this damage.</p>", [melee("Body", "4d8+18", "bludgeoning")]);
    assert.deepEqual([g.targeting.trample.size, g.resolution.check.against.value, g.notes], ["large", 41, ["The gluttonworm can use this Strike on each creature only once in a single use of Gulping Charge."]]);
    assert.match(g.confirmHit, /Only the creatures its body Strike hit/);
});

test("held creature: Gnaw's damage on one Grabbed creature; Overwhelm's save the GM's; tossing or exposing stays the GM's", () => {
    const gnaw = play("Gnaw", "<p><strong>Requirements</strong> The bergworm has a creature @UUID[Compendium.pf2e.conditionitems.Item.kWc1fhmv9LBiTuei]{Grabbed} from its jaws Strike</p><hr /><p><strong>Effect</strong> The bergworm gnaws on the target creature, burrowing through its flesh and freezing its skin. This deals @Damage[1d10[piercing],1d6[cold]]{1d10 piercing damage and 1d6 cold damage}. A creature that takes cold damage in this way is @UUID[Compendium.pf2e.conditionitems.Item.i3OJZU2nk64Df3xm]{Clumsy 1} until it receives any kind or amount of healing.</p>");
    assert.deepEqual([gnaw.targeting.held, gnaw.resolution.check.roll, gnaw.resolution.outcomes.success.damage.multiplier, gnaw.resolution.outcomes.success.effects], [true, "automatic", 1, []]);
    const over = play("Overwhelm", "<p><strong>Requirements</strong> The muckish creep has a creature @UUID[Compendium.pf2e.conditionitems.Item.kWc1fhmv9LBiTuei]{Grabbed}.</p><hr /><p><strong>Effect</strong> The muckish creep fills the grabbed creature's mouth and nose with mud. The creature begins to suffocate unless it succeeds at a @Check[fortitude|dc:23] save. The suffocating creature or any adjacent creatures can clear the suffocating creature's airway with an Interact action.</p>");
    assert.deepEqual([over.targeting.held, over.assist, over.privateWords, over.confirmRequires], [true, true, true, undefined]);
    const toss = play("Antler Toss", "<p><strong>Requirements</strong> The barking stag has a creature Grabbed with its antler</p><hr /><p><strong>Effect</strong> The barking stag tosses the grabbed creature 20 feet into the air and up to 15 feet away in a direction of its choice, dealing @Damage[(3d10+12)[piercing]] damage plus falling damage to the creature.</p>");
    assert.equal(toss?.targeting?.held, undefined);
    const bite = play("Venomous Bite", "<p><strong>Requirements</strong> The palpares has a creature Grabbed</p><p><strong>Effect</strong> The palpares uses its mandibles to inject venom, dealing @Damage[3d8[acid]] damage and exposes the creature to palpares venom.</p>");
    assert.equal(bite?.targeting?.held, undefined);
});
