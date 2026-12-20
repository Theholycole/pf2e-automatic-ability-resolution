// (2026-12-20, saves audit "Trigger" family, part 1) Reactions to being hurt: Freezing Blood, Vitrumantic Stoneskin, Stir the Spores, Spore Cloud.
import test from "node:test";
import assert from "node:assert/strict";
import { compileAbility } from "../src/compiler/index.js";

const make = (name, html) => compileAbility({ type: "action", name, system: { slug: null, actionType: { value: "reaction" }, actions: { value: null }, traits: { value: [] }, rules: [], description: { value: html } }, actor: { name: "M", items: [] } }, { actor: { name: "M", items: [] } });

test("Freezing Blood: 1d4 cold and Slowed 1 for 1 round on the attacker", () => {
    const p = make("Freezing Blood", "<p><strong>Trigger</strong> An adjacent creature deals piercing or slashing damage to the wyrmling</p><hr /><p><strong>Effect</strong> The wyrmling's blood splatters onto the triggering creature, dealing @Damage[1d4[cold]] damage. A creature that takes cold damage in this way is @UUID[Compendium.pf2e.conditionitems.Item.xYTAsEpcJE1Ccni3]{Slowed 1} for 1 round.</p>");
    assert.deepEqual([p.trigger.event, p.trigger.damageTypes, p.targeting.target, p.resolution.outcomes.success.damage.formulas, p.resolution.outcomes.success.effects.map((e) => [e.slug, e.value, e.duration.value])].concat([p.trigger.within, p.conditionIfDamaged]), ["damaged", ["piercing", "slashing"], "the attacker", [{ formula: "1d4[cold]" }], [["slowed", 1, 1]], 5, ["slowed"]]);
});

test("Vitrumantic Stoneskin: 3d10 piercing on the attacker, its requirement a note", () => {
    const p = make("Vitrumantic Stoneskin", "<p><strong>Trigger</strong> An adjacent creature Strikes Ibrium with a melee weapon or unarmed attack and deals damage</p>\n<p><strong>Requirements</strong> Ibrium has a @UUID[Compendium.pf2e.spells-srd.Item.2BV2yYPfVJ5zirZt]{Mountain Resilience} spell currently active</p>\n<hr />\n<p><strong>Effect</strong> Ibrium's unique stoneskin spell manifests as a protective layer of deadly sharp glass. Glass shards burst out from Ibrium's skin, dealing @Damage[3d10[piercing]] damage to the attacker.</p>");
    assert.deepEqual([p.targeting.target, p.trigger.event, p.trigger.within, p.resolution.outcomes.success.damage.formulas], ["the attacker", "damaged", 5, [{ formula: "3d10[piercing]" }]]);
    assert.match(p.trigger.confirm, /Mountain Resilience.*melee weapon or unarmed Strike/);
});

test("Stir the Spores: a Fortitude save around it, Sickened on a failure, its recharge; the type list read whole", () => {
    const p = make("Stir the Spores", "<p><strong>Frequency</strong> once per [[/gmr 1d4 #Recharge Stir the Spores]] rounds</p>\n<p><strong>Trigger</strong> The sporeborn skull takes bludgeoning, piercing, or slashing damage</p>\n<hr />\n<p><strong>Effect</strong> The impact scatters spores onto all creatures within 5 feet, making them @UUID[Compendium.pf2e.conditionitems.Item.fesd1n5eVhpCSS18]{Sickened 1} (@Check[fortitude|dc:18] negates).</p>");
    assert.deepEqual([p.trigger.damageTypes, p.trigger.recharge, p.targeting.around, p.resolution.check.statistic, p.resolution.check.against.value, p.resolution.outcomes.failure.effects[0].slug, p.resolution.outcomes.success.effects.length], [["bludgeoning", "piercing", "slashing"], { formula: "1d4" }, true, "fortitude", 18, "sickened", 0]);
});

test("Spore Cloud: persistent poison on each adjacent living creature but fungi", () => {
    const p = make("Spore Cloud", "<p><strong>Trigger</strong> The Tanglebriar isqulug is hit by a melee attack</p><hr /><p><strong>Effect</strong> The Tanglebriar isqulug unleashes a cloud of toxic spores that burrow into the skin of any living nonfungus creature that is adjacent to them. The spores deal @Damage[2d6[persistent,poison]] damage, and as long as the damage persists, the creature is @UUID[Compendium.pf2e.conditionitems.Item.i3OJZU2nk64Df3xm]{Clumsy 1} from the numbness caused by the spores.</p>");
    assert.deepEqual([p.trigger.event, p.targeting.living, p.targeting.notTraits, p.resolution.outcomes.success.damage.formulas], ["hit-by", true, ["fungus"], [{ formula: "2d6[persistent,poison]" }]]);
});

test("Share Pain and Splatter: what it took, sent back with a basic save", () => {
    const a = make("Share Pain", "<p><strong>Trigger</strong> A creature within 30 feet of the invidiak deals damage to the invidiak</p><hr /><p><strong>Effect</strong> An echo of the invidiak's pain lashes out at the triggering creature, dealing an amount of nonlethal mental damage equal to half the damage the invidiak took from the triggering attack (@Check[will|dc:25|basic] save). On a critical failure, the target is @UUID[Compendium.pf2e.conditionitems.Item.fesd1n5eVhpCSS18]{Sickened 1}.</p>");
    assert.deepEqual([a.trigger, a.fromTrigger, a.resolution.check.statistic, a.resolution.outcomes.criticalFailure.effects.map((e) => e.slug), a.targeting.target], [{ event: "damaged", reaction: true, within: 30 }, { fraction: 0.5, type: "mental", nonlethal: true }, "will", ["sickened"], "the triggering creature"]);
    const b = make("Splatter", "<p><strong>Trigger</strong> The crawling slurry takes bludgeoning damage from a creature it can sense within 10 feet</p>\n<hr />\n<p><strong>Effect</strong> The crawling slurry ejects a splash of acid onto the creature, dealing acid damage equal to the bludgeoning damage dealt to the crawling slurry (@Check[reflex|dc:37|basic]).</p>");
    assert.deepEqual([b.trigger, b.fromTrigger, b.resolution.check.statistic], [{ event: "damaged", reaction: true, within: 10, damageTypes: ["bludgeoning"] }, { fraction: 1, of: "bludgeoning", type: "acid" }, "reflex"]);
});

test("Slough: offered as it gains persistent damage or a hold; a DC 5 flat check ends it", () => {
    const p = make("Slough", "<p><strong>Trigger</strong> The skinslough gains a persistent damage condition or becomes @UUID[Compendium.pf2e.conditionitems.Item.kWc1fhmv9LBiTuei]{Grabbed}, @UUID[Compendium.pf2e.conditionitems.Item.eIcWbB5o3pP6OIMe]{Immobilized}, or @UUID[Compendium.pf2e.conditionitems.Item.VcDeM8A5oI6VqhbM]{Restrained}</p><hr /><p><strong>Effect</strong> The skinslough sheds part of its skin and attempts a @Check[flat|dc:5] to end the condition.</p>");
    assert.deepEqual(p, { builtin: "negate-condition", conditions: ["persistent-damage", "grabbed", "immobilized", "restrained"], flat: 5 });
});

test("Brimstone Defense: resistance 8 to the fire; the burn back on a touch, a note", () => {
    const p = make("Brimstone Defense", "<p><strong>Trigger</strong> The Chelaxian devilcaster takes fire damage</p><hr /><p><strong>Effect</strong> The Chelaxian devilcaster gains resistance 8 to fire against the triggering attack. If this damage came from an unarmed attack, a non-reach melee weapon, or a spell with a range of touch, the creature who caused the damage takes @Damage[8[fire]] damage.</p>");
    assert.deepEqual([p.builtin, p.value, p.on, p.types], ["resist-damage", 8, ["fire"], ["fire"]]);
    assert.match(p.note, /non-reach melee weapon.*8 fire damage/);
});

test("Profane Whispers: persistent mental on every living creature around it; the fever save and its day, notes", () => {
    const p = compileAbility({ type: "action", name: "Profane Whispers", system: { slug: null, actionType: { value: "action" }, actions: { value: 2 }, traits: { value: ["auditory", "mental", "occult"] }, rules: [], description: { value: "<p>The ghoul whispers profane secrets of undeath. Living creatures within @Template[emanation|distance:10]{10 feet} of the ghoul take @Damage[2d8[persistent,mental]|options:area-damage] damage. Those with ghoul fever must also succeed at a @Check[will|dc:29|options:area-effect] save or have the disease advance one step. The profane ghoul can't use Profane Whispers again for 24 hours.</p>" } }, actor: { name: "G", items: [] } }, { actor: { name: "G", items: [] } });
    assert.deepEqual([p.targeting.area, p.targeting.living, p.resolution.outcomes.success.damage.formulas, p.damageOptions], [{ type: "emanation", value: 10 }, true, [{ formula: "2d8[persistent,mental]" }], ["area-damage"]]);
    assert.match(p.notes.join(" "), /DC 29 Will save.*24 hours/);
});

test("Blood Accusation: its Demoralize at a creature within 30 feet taking persistent bleed; the crit's mental damage, a note", () => {
    const p = make("Blood Accusation", "<p><strong>Trigger</strong> A creature within 30 feet of the corrupted blade spirit takes persistent bleed damage</p>\n<hr />\n<p><strong>Effect</strong> The corrupted blade spirit shapes the spilled blood into words that remind the bleeding creature of their fears, mistakes, and shames. The corrupted blade spirit Demoralizes the creature, additionally dealing @Damage[1d6[mental]] damage on a critical success.</p>");
    assert.deepEqual([p.builtin, p.triggers, p.within, p.skill], ["reaction-strike", ["bleeding"], 30, "demoralize"]);
    assert.match(p.note, /critical success.*1d6 mental/);
});

test("Scorching Gaze: a weapon attack on it or an ally within 30 feet; 4d8 fire on the attacker unless it lets go, the GM asks", () => {
    const p = make("Scorching Gaze", "<p><strong>Trigger</strong> A creature within 30 feet targets the sanzuwu or one of their allies with a weapon attack</p>\n<hr />\n<p><strong>Effect</strong> The sanzuwu focuses their gaze on the triggering creature&#39;s weapon, heating it to a burning temperature for an instant. The creature takes @Damage[4d8[fire]] damage unless the creature Releases the weapon as a free action.</p>");
    assert.deepEqual([p.trigger.event, p.trigger.allies, p.trigger.weapon, p.trigger.within, p.targeting.target, p.resolution.outcomes.success.damage.formulas[0].formula], ["attacked", true, true, 30, "the triggering creature", "4d8[fire]"]);
    assert.equal(p.trigger.release, true);
});

test("Raptor Jaw Disarm: on a melee miss; two ways — the limb (6d6 bludgeoning, Clumsy 1 until reset) or the weapon (the GM's)", () => {
    const p = make("Raptor Jaw Disarm", "<p><strong>Frequency</strong> once per round</p>\n<p><strong>Trigger</strong> A creature makes a melee Strike against the worldwatcher but misses</p>\n<hr />\n<p><strong>Effect</strong> The worldwatcher breaks the triggering creature's limb or weapon. If the triggering Strike was an unarmed attack, the triggering creature takes @Damage[6d6[bludgeoning]] damage and becomes @UUID[Compendium.pf2e.conditionitems.Item.i3OJZU2nk64Df3xm]{Clumsy 1} until the limb is reset (an Interact action with the manipulate trait). If the triggering Strike was a weapon Strike, the weapon takes @Damage[6d6[bludgeoning]] damage.</p>");
    assert.deepEqual([p.builtin, p.trigger.event, p.trigger.missed, p.trigger.melee, p.modes.length], ["modes", "hit-by", true, true, 2]);
    const limb = p.modes[0].plan.resolution.outcomes.success;
    assert.deepEqual([limb.damage.formulas[0].formula, limb.effects[0].slug, limb.effects[0].value], ["6d6[bludgeoning]", "clumsy", 1]);
    assert.equal(p.modes[1].plan, null);
    assert.match(p.modes[1].notes[0], /weapon takes 6d6 bludgeoning/);
    assert.deepEqual([p.modes[0].plan.lockTargets, p.modes[0].plan.recipient, p.trigger.strike, p.notes], [true, { count: 1, within: null }, true, ["Once per round (the GM's)."]]);
    assert.deepEqual(p.recipient, { count: 1, within: null });
});

test("Are You Sure About That?: the GM's trigger; a Will save at one creature within 30 feet, its action disrupted on a failure; the immunity, a note", () => {
    const p = make("Are You Sure About That?", "<p><strong>Trigger</strong> A creature within 30 feet who's visible to Granny Hu and who has been exposed to Want to Try Me? in the past week says or does something that would be against Granny Hu's interests</p>\n<hr />\n<p><strong>Effect</strong> Granny Hu makes a subtle gesture, reminding the triggering creature of their secret. The creature must succeed at a @Check[will|dc:22] Save or the triggering action is disrupted. Regardless of the outcome, the creature then becomes temporarily immune to this ability for 24 hours.</p>");
    assert.deepEqual([p.trigger.event, p.targeting.range, p.resolution.check.statistic, p.resolution.check.against.value, p.resolution.outcomes.failure.manualInstructions], ["use", "30 feet", "will", 22, ["{target}'s triggering action is disrupted."]]);
    assert.match(p.gmText, /^Trigger: A creature within 30 feet/);
    assert.match(p.notes.join(" "), /immune to it for 24 hours/);
    assert.deepEqual(p.recipient, { count: 1, within: 30 });
});

test("Perverse Prayer: a divine spell cast within 30 feet; a Will save or the spell is disrupted; the Sustain and the verbal component, the GM's", () => {
    const p = make("Perverse Prayer", "<p><strong>Trigger</strong> A creature within 30 feet uses the Sustain a Spell action to sustain a divine spell or the Cast a Spell action to cast a divine spell with a verbal component</p>\n<hr />\n<p><strong>Effect</strong> The herecite warps the caster's prayers into a sacrilegious echo praising the evils of its own deity. The triggering caster must succeed at a @Check[will|dc:29] saving throw or their spell is disrupted and their action wasted.</p>");
    assert.deepEqual([p.trigger.event, p.trigger.triggers, p.trigger.within, p.trigger.tradition, p.trigger.verbal, p.resolution.check.against.value], ["provoke", ["cast"], 30, "divine", true, 29]);
    assert.match(p.notes.join(" "), /Sustains a divine spell/);
});

test("Rhapsodic Flourish (Ghostlight Sister): \"would roll a save\" too — Performance in place of it, against auditory or sonic effects", () => {
    const p = make("Rhapsodic Flourish", "<p><strong>Trigger</strong> The Ghostlight Sister would roll a save against an auditory or sonic effect</p><hr /><p><strong>Effect</strong> The Ghostlight Sister performs a refrain that deflects sonic vibrations and rolls a @Check[performance] check in place of the triggering saving throw. Sonic feedback rebounds from the effect, dealing @Damage[1d6[sonic]] damage to the source of the triggering effect if the Performance check succeeded or @Damage[2d6[sonic]] damage to the Ghostlight Sister on a failure.</p>");
    assert.deepEqual([p.builtin, p.skill, p.against, p.instead], ["save-skill", "performance", ["auditory", "sonic"], true]);
});

test("Gadget Defense: Crafting in place of any save, the GM confirming the effect deals Hit Point damage; the lockout, a note", () => {
    const p = make("Gadget Defense", "<p><strong>Trigger</strong> Zaiho would roll a saving throw against an effect that would cause Hit Point damage</p><hr /><p><strong>Effect</strong> Zaiho quickly procures some outlandish gadget or device from his pouches to protect himself from the triggering effect. Rather than roll the normal saving throw against the effect, Zaiho instead attempts a @Check[crafting] check in place of that saving throw, treating the result of this check as the result of the saving throw instead. If this results in a critical failure, Zaiho's gadgets are damaged, and he can no longer use this reaction for 24 hours.</p>");
    assert.deepEqual([p.builtin, p.skill, p.against, p.instead, p.confirm], ["save-skill", "crafting", undefined, true, "Would that effect deal Hit Point damage?"]);
    assert.match(p.notes[0], /24 hours/);
});

test("Spellblock Ledger: targeted by a spell — a DC 5 flat check to absorb it; recharge 1d4 rounds either way", () => {
    const p = make("Spellblock Ledger", "<p><strong>Trigger</strong> Cizoboseth is targeted by a spell</p><hr /><p><strong>Effect</strong> Cizoboseth flings a ledger from his personal archive at the spell. He attempts a @Check[flat|dc:5]. On a success, the ledger fully absorbs the effects of the spell and burns up into a harmless pile of ash. Regardless of the result, Cizoboseth can't use this ability again for [[/gmr 1d4 #Recharge this ability]]{1d4 rounds}.</p>");
    assert.deepEqual(p, { builtin: "spell-absorb", dc: 5, recharge: "1d4" });
});

test("Redirect Magic: a save card at the caster — 1d6 per spell rank on a failure or worse, a success negates; filled in as it's used", () => {
    const p = make("Redirect Magic", "<p><strong>Trigger</strong> Nathatel succeeds at a save against a foe's harmful spell, or a foe fails a spell attack roll against him</p>\n<hr />\n<p><strong>Effect</strong> Nathatel redirects the spell's energy back at its caster. The caster takes @Damage[1d6[bludgeoning]] damage per spell rank (@Check[reflex|dc:23] negates). If the harmful spell dealt damage of a particular type, such fire damage, use that type instead of bludgeoning.</p>");
    assert.deepEqual([p.trigger, p.targeting.target, p.perRank, p.resolution.check.statistic, p.resolution.check.against.value], [{ event: "redirect-spell", reaction: true }, "the triggering creature", { count: 1, die: "d6", type: "bludgeoning" }, "reflex", 23]);
    assert.deepEqual([p.resolution.outcomes.success.damage.mode, p.resolution.outcomes.failure.damage.formulas, p.resolution.outcomes.criticalFailure.damage.formulas], ["none", [{ formula: "1d6[bludgeoning]" }], [{ formula: "1d6[bludgeoning]" }]]);
});
