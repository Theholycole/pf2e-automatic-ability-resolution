// (Follow-up audit A3, 2026-12-20) Strike activities read from their pack text (test/fixtures/strike-exceptions.json): Avalanche Pummel and Cruel Shot's
// damage on an ordinary miss and none on a critical one; Hit 'Em Hard's two-attack count, its toggle, the save on a critical hit only; For Nirmathas!'s two
// Strikes at one creature with its −2 toggle, the save when both hit; Thunderous Tail's different creatures, DC by degree; Bloody Assault's bleed only
// once both Strikes hit and PF2e applied damage to each.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const ID = "pf2e-automatic-ability-resolution";
const FIX = JSON.parse(fs.readFileSync(new URL("./fixtures/strike-exceptions.json", import.meta.url)));
const posted = [];
const warns = [];
const users = [{ id: "gm", isGM: true }];
const scene = { uuid: "Scene.t", id: "t", grid: { size: 100, distance: 5 }, tokens: [] };
const tokenOf = (name, x = 100) => { const actor = { uuid: `Actor.${name}`, name, type: "npc", traits: new Set(), system: { attributes: { hp: { value: 30, max: 30 } } }, itemTypes: { action: [], condition: [], effect: [] }, conditions: { active: [] }, isOfType: (kind) => kind === "creature" }; return { id: name, uuid: `Token.${name}`, name, parent: scene, x, y: 0, width: 1, height: 1, elevation: 0, actor, object: null }; };
const items = new Map();
Object.assign(globalThis, {
    Hooks: { on() {}, callAll() {}, once() {} },
    ui: { notifications: { error() {}, warn: (text) => warns.push(text) } },
    game: { user: users[0], users: Object.assign(users, { activeGM: users[0] }), modules: { get: () => null }, messages: new Map(), time: { worldTime: 0 }, combat: null, combats: null },
    document: { getElementById: () => true, querySelectorAll: () => [] },
    canvas: { scene },
    ChatMessage: { getWhisperRecipients: () => users, getSpeaker: () => ({ alias: "GM" }), create: async (data) => { posted.push(data); return { id: `m${posted.length}`, ...data }; } },
    fromUuidSync: () => null,
    fromUuid: async (uuid) => items.get(uuid) ?? [...scene.tokens, ...scene.tokens.map((token) => token.actor)].find((each) => each.uuid === uuid) ?? null
});
users[0].isSelf = true;
const live = await import("../scripts/live.js");
const { compileAbility } = await import("../src/compiler/index.js");
const cards = () => posted.filter((data) => data.flags?.[ID]?.card).map((data) => data.flags[ID].card);

function creature(name) {
    const fix = FIX[name];
    const t = tokenOf(fix.creature.replace(/\W+/g, ""), 0);
    t.actor.rollOptions = { all: {}, damage: {} };
    t.actor.toggles = [];
    t.actor.toggleRollOption = async (domain, option, itemId, value) => { t.actor.toggles.push([domain, option, value]); (t.actor.rollOptions[domain] ??= {})[option] = value; };
    t.actor.items = fix.strikes.map((strike) => ({ type: "melee", name: strike.name, system: { traits: { value: strike.traits }, damageRolls: { a: strike.damage } } }));
    const item = { type: "action", id: name.replace(/\W+/g, ""), name, uuid: null, actor: t.actor, flags: {}, async setFlag(scope, key, value) { (this.flags[scope] ??= {})[key] = value; }, async unsetFlag(scope, key) { delete this.flags[scope]?.[key]; }, system: { slug: null, actionType: { value: "action" }, actions: { value: fix.actions }, traits: { value: [] }, rules: fix.rules, description: { value: fix.description } } };
    const plan = compileAbility(item, { actor: t.actor, pack: fix.pack });
    scene.tokens = [t];
    return { t, item, plan, weapon: (strikeName, ranged = false) => { const weapon = { name: strikeName, type: "melee", uuid: `Item.${t.id}-${strikeName.replace(/\W+/g, "")}`, actor: t.actor, isRanged: ranged, system: { traits: { value: [] } } }; items.set(weapon.uuid, weapon); return weapon; } };
}
const foes = (...names) => { const list = names.map((name, index) => tokenOf(name, 100 * (index + 1))); scene.tokens.push(...list); return list; };
const attack = (src, target, weapon, outcome) => live.cardsForRiders({ token: src, actor: src.actor, flags: { pf2e: { origin: { uuid: weapon.uuid }, context: { type: "attack-roll", target: { token: target?.uuid ?? null }, outcome, options: [] } } } });
const fresh = () => { posted.length = 0; warns.length = 0; };

test("the six compile from their pack text", () => {
    const avalanche = creature("Avalanche Pummel").plan;
    assert.deepEqual([avalanche.strike, avalanche.onHit.conditions.map((c) => [c.slug, c.duration.expiry, c.duration.anchor]), avalanche.onHit.critical.map((c) => c.slug), avalanche.onHit.missDamage], ["icicle gouge", [["dazzled", "turn-start", "source-turn"]], ["blinded"], ["13[piercing]"]]);
    const cruel = creature("Cruel Shot").plan;
    assert.deepEqual([cruel.strike, cruel.strikeRanged, cruel.onHit.damage, cruel.onHit.missDamage, cruel.nativeToggle.option], ["shortbow", true, [], ["2d6[untyped]"], "cruel-shot"]);
    const hard = creature("Hit 'Em Hard").plan;
    assert.deepEqual([hard.strike, hard.countsAs, hard.onHit.damage, hard.onHit.saveOn, hard.onHit.save.resolution.check.against.value, hard.nativeToggle.option], ["club", 2, [], "criticalSuccess", 18, "hit-em-hard"]);
    const nir = creature("For Nirmathas!").plan;
    assert.deepEqual([nir.strike, nir.series.count, nir.series.target, nir.series.bothHit.resolution.check.against.value, nir.nativeToggle.option], ["battle axe", 2, "same", 26, "for-nirmathas"]);
    const tail = creature("Thunderous Tail").plan;
    assert.deepEqual([tail.strike, tail.series.count, tail.series.target, tail.series.perHit.success.resolution.check.against.value, tail.series.perHit.criticalSuccess.resolution.check.against.value], ["tail", 3, "different", 25, 30]);
    const bloody = creature("Bloody Assault").plan;
    assert.deepEqual([bloody.strike, bloody.series.count, bloody.series.target, bloody.series.bothDamaged.resolution.outcomes.success.damage.formulas[0].formula], [null, 2, "different", "2d6[persistent,bleed]"]);
});

test("Avalanche Pummel and Cruel Shot: an ordinary miss still deals damage, a critical miss none; Cruel Shot's hit adds no card of its own", async () => {
    for (const [name, strike, ranged, amount] of [["Avalanche Pummel", "Icicle Gouge", false, "13[piercing]"], ["Cruel Shot", "Shortbow", true, "2d6[untyped]"]]) {
        for (const [outcome, expected] of [["failure", [amount]], ["criticalFailure", null]]) {
            fresh();
            const c = creature(name);
            const [foe] = foes(`Foe-${name}-${outcome}`);
            await live.playAbility(c.item, c.plan, c.t, [foe]);
            await attack(c.t, foe, c.weapon(strike, ranged), outcome);
            const card = cards()[0];
            assert.deepEqual(card ? card.plan.resolution.outcomes.failure.damage.formulas.map((f) => f.formula) : null, expected, `${name} ${outcome}`);
        }
    }
    fresh();
    const c = creature("Avalanche Pummel");
    const [foe] = foes("Dazzle");
    await live.playAbility(c.item, c.plan, c.t, [foe]);
    await attack(c.t, foe, c.weapon("Icicle Gouge"), "criticalSuccess");
    assert.deepEqual(cards()[0].plan.resolution.outcomes.criticalSuccess.effects.map((e) => e.slug), ["blinded"]);
    fresh();
    const cruel = creature("Cruel Shot");
    const [mark] = foes("Mark");
    await live.playAbility(cruel.item, cruel.plan, cruel.t, [mark]);
    assert.deepEqual(cruel.t.actor.toggles, [["all", "cruel-shot", true]]);
    await attack(cruel.t, mark, cruel.weapon("Shortbow", true), "success");
    assert.equal(cards().length, 0, "its sheet's own dice; no card");
});

test("Hit 'Em Hard: a save card on a critical hit only", async () => {
    for (const [outcome, count] of [["success", 0], ["criticalSuccess", 1]]) {
        fresh();
        const c = creature("Hit 'Em Hard");
        const [foe] = foes(`Club-${outcome}`);
        await live.playAbility(c.item, c.plan, c.t, [foe]);
        await attack(c.t, foe, c.weapon("Club"), outcome);
        assert.equal(cards().length, count, outcome);
    }
});

test("For Nirmathas!: both hits on one creature, the save; one miss, none; a Strike at another creature not counted; its −2 back after the second attack", async () => {
    fresh();
    let c = creature("For Nirmathas!");
    const [a, b] = foes("NA", "NB");
    const axe = c.weapon("Battle Axe");
    await live.playAbility(c.item, c.plan, c.t, [a]);
    assert.equal(c.t.actor.rollOptions.all["for-nirmathas"], true);
    await attack(c.t, a, axe, "success");
    await attack(c.t, b, axe, "success");
    assert.match(warns.at(-1), /all against NA/);
    assert.equal(c.t.actor.rollOptions.all["for-nirmathas"], true, "still on for the second Strike");
    await attack(c.t, a, axe, "criticalSuccess");
    assert.equal(c.t.actor.rollOptions.all["for-nirmathas"], false);
    assert.deepEqual(cards().map((card) => [card.targets.map((t) => t.name), card.plan.resolution.check.against.value]), [[["NA"], 26]]);
    fresh();
    c = creature("For Nirmathas!");
    const [m] = foes("NM");
    await live.playAbility(c.item, c.plan, c.t, [m]);
    await attack(c.t, m, c.weapon("Battle Axe"), "success");
    await attack(c.t, m, c.weapon("Battle Axe"), "failure");
    assert.equal(cards().length, 0);
});

test("Thunderous Tail: a save per hit, DC 25 or 30 by the degree; a creature already struck not counted; at most three", async () => {
    fresh();
    const c = creature("Thunderous Tail");
    const [a, b, d, e] = foes("TA", "TB", "TD", "TE");
    const tail = c.weapon("Tail");
    await live.playAbility(c.item, c.plan, c.t, []);
    await attack(c.t, a, tail, "success");
    await attack(c.t, a, tail, "success");
    assert.match(warns.at(-1), /already struck/);
    await attack(c.t, b, tail, "criticalSuccess");
    await attack(c.t, d, tail, "failure");
    await attack(c.t, e, tail, "success");
    assert.deepEqual(cards().map((card) => [card.targets[0].name, card.plan.resolution.check.against.value]), [["TA", 25], ["TB", 30]]);
});

test("Bloody Assault: bleed on both once both hit and PF2e applied damage from those Strikes; fully resisted on one, none; a miss, none", async () => {
    const taken = (victim, weapon, lost = 5) => live.seriesAfterDamage({ flags: { pf2e: { context: { type: "damage-taken" }, origin: { uuid: weapon.uuid }, appliedDamage: { uuid: victim.actor.uuid, isHealing: false, updates: lost ? [{ path: "system.attributes.hp.value", value: lost }] : [] } } } });
    for (const mode of ["both", "resisted", "miss", "other-source"]) {
        fresh();
        const c = creature("Bloody Assault");
        const [a, b] = foes(`BA-${mode}`, `BB-${mode}`);
        const axe = c.weapon("Orc Necksplitter");
        await live.playAbility(c.item, c.plan, c.t, []);
        await attack(c.t, a, axe, "success");
        await taken(a, axe);
        await attack(c.t, b, axe, mode === "miss" ? "failure" : "success");
        if (mode === "both") await taken(b, axe);
        if (mode === "resisted") await taken(b, axe, 0);
        if (mode === "other-source") await taken(b, { uuid: "Item.someone-else" });
        const expected = mode === "both" ? [[`BA-${mode}`, `BB-${mode}`]] : [];
        assert.deepEqual(cards().map((card) => card.targets.map((t) => t.name)), expected, mode);
    }
});
