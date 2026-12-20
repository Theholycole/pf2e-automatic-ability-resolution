// (2026-12-20, saves audit "Trigger" family, part 1) Reactions to being hurt: Freezing Blood, Vitrumantic Stoneskin, Stir the Spores, Spore Cloud.
import test from "node:test";
import assert from "node:assert/strict";
import { compileAbility } from "../src/compiler/index.js";

const make = (name, html) => compileAbility({ type: "action", name, system: { slug: null, actionType: { value: "reaction" }, actions: { value: null }, traits: { value: [] }, rules: [], description: { value: html } }, actor: { name: "M", items: [] } }, { actor: { name: "M", items: [] } });

test("Freezing Blood: 1d4 cold and Slowed 1 for 1 round on the attacker", () => {
    const p = make("Freezing Blood", "<p><strong>Trigger</strong> An adjacent creature deals piercing or slashing damage to the wyrmling</p><hr /><p><strong>Effect</strong> The wyrmling's blood splatters onto the triggering creature, dealing @Damage[1d4[cold]] damage. A creature that takes cold damage in this way is @UUID[Compendium.pf2e.conditionitems.Item.xYTAsEpcJE1Ccni3]{Slowed 1} for 1 round.</p>");
    assert.deepEqual([p.trigger.event, p.trigger.damageTypes, p.targeting.target, p.resolution.outcomes.success.damage.formulas, p.resolution.outcomes.success.effects.map((e) => [e.slug, e.value, e.duration.value])], ["hit-by", ["piercing", "slashing"], "the attacker", [{ formula: "1d4[cold]" }], [["slowed", 1, 1]]]);
});

test("Vitrumantic Stoneskin: 3d10 piercing on the attacker, its requirement a note", () => {
    const p = make("Vitrumantic Stoneskin", "<p><strong>Trigger</strong> An adjacent creature Strikes Ibrium with a melee weapon or unarmed attack and deals damage</p>\n<p><strong>Requirements</strong> Ibrium has a @UUID[Compendium.pf2e.spells-srd.Item.2BV2yYPfVJ5zirZt]{Mountain Resilience} spell currently active</p>\n<hr />\n<p><strong>Effect</strong> Ibrium's unique stoneskin spell manifests as a protective layer of deadly sharp glass. Glass shards burst out from Ibrium's skin, dealing @Damage[3d10[piercing]] damage to the attacker.</p>");
    assert.deepEqual([p.targeting.target, p.resolution.outcomes.success.damage.formulas, p.notes[0]], ["the attacker", [{ formula: "3d10[piercing]" }], "Requirement: Ibrium has a Mountain Resilience spell currently active."]);
});

test("Stir the Spores: a Fortitude save around it, Sickened on a failure, its recharge; the type list read whole", () => {
    const p = make("Stir the Spores", "<p><strong>Frequency</strong> once per [[/gmr 1d4 #Recharge Stir the Spores]] rounds</p>\n<p><strong>Trigger</strong> The sporeborn skull takes bludgeoning, piercing, or slashing damage</p>\n<hr />\n<p><strong>Effect</strong> The impact scatters spores onto all creatures within 5 feet, making them @UUID[Compendium.pf2e.conditionitems.Item.fesd1n5eVhpCSS18]{Sickened 1} (@Check[fortitude|dc:18] negates).</p>");
    assert.deepEqual([p.trigger.damageTypes, p.trigger.recharge, p.targeting.around, p.resolution.check.statistic, p.resolution.check.against.value, p.resolution.outcomes.failure.effects[0].slug, p.resolution.outcomes.success.effects.length], [["bludgeoning", "piercing", "slashing"], { formula: "1d4" }, true, "fortitude", 18, "sickened", 0]);
});

test("Spore Cloud: persistent poison on each adjacent living creature but fungi", () => {
    const p = make("Spore Cloud", "<p><strong>Trigger</strong> The Tanglebriar isqulug is hit by a melee attack</p><hr /><p><strong>Effect</strong> The Tanglebriar isqulug unleashes a cloud of toxic spores that burrow into the skin of any living nonfungus creature that is adjacent to them. The spores deal @Damage[2d6[persistent,poison]] damage, and as long as the damage persists, the creature is @UUID[Compendium.pf2e.conditionitems.Item.i3OJZU2nk64Df3xm]{Clumsy 1} from the numbness caused by the spores.</p>");
    assert.deepEqual([p.trigger.event, p.targeting.living, p.targeting.notTraits, p.resolution.outcomes.success.effects], ["hit-by", true, ["fungus"], [{ kind: "condition", slug: "persistent-damage", damage: { formula: "2d6", type: "poison" } }]]);
});
