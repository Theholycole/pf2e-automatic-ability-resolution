// (2026-12-20, Astra's saves audit, "Save assist") An adventure creature's action with one printed save and nothing else read: offered as that
// save, its printed results on the card for the GM; one plain condition sentence applied by the card. Not a reaction's, not one at a later time.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { compileAbility } from "../src/compiler/index.js";

const texts = JSON.parse(fs.readFileSync(new URL("./fixtures/multi-save.json", import.meta.url)));
const adventure = { name: "Adventure Creature", items: [], _stats: { compendiumSource: "Compendium.pf2e.extinction-curse-bestiary.Actor.x" } };
const plan = (id, actor = adventure) => { const t = texts[id]; return compileAbility({ type: "action", name: t.name, system: { slug: null, actionType: { value: t.type }, actions: { value: t.actions }, traits: { value: t.traits }, description: { value: t.html } } }, { actor }); };

// (Follow-up audit C1 supersedes the assist: the revelry table is now played — its d6 rolled, each row's Will 24 save; test/followups-c1.test.js.)
test("Join Us!: its DC 24 Will save on each revelry the d6 picks (follow-up audit C1)", () => {
    const p = plan(124);
    assert.deepEqual([p.builtin, p.random.formula, p.modes.map((mode) => mode.name)], ["modes", "1d6", ["1–2: Dancing", "3–4: Drinking", "5–6: Eating"]]);
    for (const mode of p.modes) assert.deepEqual([mode.plan.resolution.check.statistic, mode.plan.resolution.check.against.value, mode.plan.resolution.check.basic], ["will", 24, false]);
});

test("Remove Face: what it needs first (impersonating a creature with a face) the GM confirms before the card; then frightened 1 (2 on a critical failure) applied; one creature within 30 feet (follow-up audit C2)", () => {
    const face = plan(487);
    assert.deepEqual([face.assist, face.recipient, face.requires, face.gateRequires], [undefined, { count: 1, living: false, within: 30 }, "It is Impersonating a creature with a face", true]);
    assert.deepEqual([face.resolution.outcomes.failure.effects.map((effect) => `${effect.slug} ${effect.value}`), face.resolution.outcomes.criticalFailure.effects.map((effect) => `${effect.slug} ${effect.value}`)], [["frightened 1"], ["frightened 2"]]);
});

test("Flick Oil: one plain sentence of conditions, applied by degree, with its area and recharge", () => {
    const oil = plan(513);
    assert.deepEqual([oil.assist, oil.targeting.area, oil.trigger.recharge], [false, { type: "cone", value: 30 }, { formula: "1d4", unit: "rounds" }]);
    assert.deepEqual(oil.resolution.outcomes.criticalFailure.effects.map((e) => [e.slug, e.value, e.duration.value, e.duration.unit]), [["clumsy", 2, 1, "minutes"], ["sickened", 2, 1, "minutes"]]);
});

test("Inhabit Object's cooldown is at the possession's end, not its use; Siren's save at 30 feet, not 500; Spray Pollen keeps its recharge", () => {
    assert.equal(plan(168).trigger.recharge, undefined);
    assert.match(plan(168).gmText, /can't Inhabit an Object again/);
    assert.deepEqual([plan(302).targeting.range, plan(302).targeting.target], ["30 feet", "each creature it names"]);
    assert.deepEqual(plan(459).trigger.recharge, { formula: "1d6", unit: "rounds" });
});

test("left to the GM: a save at the end of each turn, one each day, a reaction's, one rolled another way, and any rulebook creature's", () => {
    // (Recheck 16: a save rolled another way — Pleasant Voices' +4 only sometimes, Command Zombie's automatic control or the better creature.)
    for (const id of [470, 284, 583, 229, 532]) assert.notEqual(plan(id)?.assist, true, texts[id].name);
    assert.notEqual(plan(124, { name: "Core", items: [], _stats: { compendiumSource: "Compendium.pf2e.pathfinder-monster-core.Actor.x" } })?.assist, true);
});

// (Saves audit, "Recovery": an adventure creature's own healing; what it needs, the GM confirms; its words to the GMs alone.)
test("self-healing: Carrion Eater, Dunk in Wax, Absorb the Bloom — rolled for itself once the GM confirms; the printed words private", () => {
    const eater = plan(536);
    assert.deepEqual([eater.targeting.target, eater.resolution.native.healing.components[0].formula, eater.confirmRequires, eater.privateWords], ["self", "10d6", true, true]);
    assert.match(eater.requires, /adjacent dead creature/);
    assert.match(eater.gmText, /any given corpse only once/);
    assert.deepEqual([plan(296).resolution.native.healing.components[0].formula, plan(296).confirmRequires], ["2d6", true]);
    assert.match(plan(244).requires, /Cradle of Lamashtu/);
});

test("self-healing left alone: another's healing, after a Strike or with damage to another, with an effect of its own to add, more it gains", () => {
    for (const id of [149, 364, 146, 138, 298, 96]) assert.notEqual(plan(id)?.resolution?.kind, "healing", texts[id].name);
});

// (Saves audit, "Strike": an adventure creature's one-Strike activity — its Strike from the sheet, PF2e's roll; the words and degree to the GMs.)
const armed = (id) => ({ ...adventure, items: texts[id].strikes.map((strike) => ({ type: "melee", name: strike.name, system: { traits: { value: strike.traits }, range: strike.range ?? null } })) });
test("strike assist: Wicked Blow's scythe, Sudden Throw's ranged Strike, Silencing Strike's only melee Strike — the printed words, damage types kept", () => {
    const blow = plan(139, armed(139));
    assert.deepEqual([blow.builtin, blow.strike, blow.series.perVictim.gate, blow.actions], ["strike-activity", "Scythe", "damaged", 2]);
    assert.equal(blow.series.perVictim.plan.resolution.outcomes.success.damage.formulas[0].formula, "3d6[persistent,bleed]");
    assert.equal(plan(95, armed(95)).strike, "ranged");
    // (Recheck 22: "He makes a Strike" — any of its Strikes, the thrown Harrow Card too.)
    assert.deepEqual([plan(553, armed(553)).anyStrike, plan(553, armed(553)).strike], [true, null]);
});

test("strike assist left alone: an attack bonus, damage in place of the Strike's, a last-action requirement, several Strikes", () => {
    for (const id of [256, 468, 104, 118, 110]) assert.notEqual(plan(id, armed(id))?.strikeAssist, true, texts[id].name);
});

// (Recheck 22) The right roller and attack mode, or left manual.
test("strike assist binds the attack mode: Palzu's ranged Jax, Felling Throw's own Strike; Sudden Throw and the portal's off-guard come first", () => {
    const palzu = plan("s-palzu", armed("s-palzu"));
    assert.deepEqual([palzu.strike, palzu.strikeRanged], ["Jax", true]);
    const urnak = plan("s-urnak", armed("s-urnak"));
    assert.deepEqual([urnak.strike, urnak.strikeRanged], ["Felling Throw", true]);
    // (Follow-up audit C4: Sudden Throw's Perception check now its own card before the Strike — DC 22, off-guard to that Strike on a failure.)
    assert.deepEqual([plan(95, armed(95)).atUse[0].resolution.check.statistic, plan(95, armed(95)).atUse[0].resolution.check.against.value], ["perception", 22]);
    assert.match(plan("s-portal", armed("s-portal")).before, /Off-Guard/);
});

test("strike assist left manual: an ally's or a command's Strike, a Disarm, a teleport first, every creature at once, a later Strike", () => {
    for (const id of ["s-hiss", "s-demon", "s-oni", "s-slurp", "s-shimmer", "s-blink", "s-arrows"]) assert.notEqual(plan(id, armed(id))?.strikeAssist, true, texts[id].name);
    const still = { ...texts["s-portal"], name: "Standstill", html: "<p>The great ironbill becomes unnervingly still. The next creature the ironbill makes a Strike against is @UUID[Compendium.pf2e.conditionitems.Item.AJh5ex99aV6VTggg]{Off-Guard} to the ironbill.</p>" };
    texts["s-still"] = still;
    assert.notEqual(plan("s-still", armed("s-portal"))?.strikeAssist, true);
});

test("strikeMatches keeps a Strike assist's mode: the ranged Jax, not the melee Jax, in either order", async () => {
    const { strikeMatches } = await import("../src/live/activity.js");
    const assist = { strike: "Jax", strikeRanged: true };
    assert.equal(strikeMatches(assist, { name: "Jax", isRanged: false }), false);
    assert.equal(strikeMatches(assist, { name: "Jax", isRanged: true }), true);
    assert.equal(strikeMatches({ strike: null, strikeRanged: false }, { name: "Battle Axe", isRanged: false }), true);
    assert.equal(strikeMatches({ strike: null, strikeRanged: false }, { name: "Shortbow", isRanged: true }), false);
    assert.equal(strikeMatches({ anyStrike: true }, { name: "Harrow Card", isRanged: true }), true);
});

// (Saves audit, "Delegate") A linked spell the ability casts: through PF2e's own spell, at its rank and DC.
test("delegate: Mask's Glare casts 3rd-rank Fear at DC 29", () => {
    const glare = plan(587);
    assert.deepEqual([glare.builtin, glare.spell.name, glare.rank, glare.dc], ["cast-spell", "Fear", 3, 29]);
    assert.ok(glare.notes.every((note) => !/DC of DC/.test(note)));
});

// (Recheck 25: Foul Concoction "functions as" Stinking Cloud in a 10-foot emanation, its caster immune — not the spell PF2e casts.)
test("delegate left manual: its own area or a change on 'functions as' (Foul Concoction), a deciding save (Quieting Rune), a 'When' rule (Ghaele's Gaze)", () => {
    for (const id of [495, 480, 108]) assert.notEqual(plan(id)?.builtin, "cast-spell", texts[id].name);
});
