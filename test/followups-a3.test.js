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
    // (Recheck 105: its sheet's die sits on every Strike's damage — never switched; the module's own die on the hit.)
    assert.deepEqual([hard.strike, hard.countsAs, hard.onHit.damage, hard.onHit.saveOn, hard.onHit.save.resolution.check.against.value, hard.nativeToggle], ["club", 2, ["1d6[strike]"], "criticalSuccess", 18, undefined]);
    const nir = creature("For Nirmathas!").plan;
    assert.deepEqual([nir.strike, nir.series.count, nir.series.target, nir.series.bothHit.resolution.check.against.value, nir.nativeToggle], ["battle axe", 2, "same", 26, undefined]);
    assert.match(nir.notes[0], /each takes a −2 penalty — add it to both rolls/);
    const tail = creature("Thunderous Tail").plan;
    assert.deepEqual([tail.strike, tail.series.count, tail.series.target, tail.series.perHit.success.resolution.check.against.value, tail.series.perHit.criticalSuccess.resolution.check.against.value, tail.series.perHit.success.resolution.check.traits], ["tail", 3, "different", 25, 30, ["animal"]]);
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

test("Hit 'Em Hard: the 1d6 on a hit, the save card on a critical hit only; its thrown club isn't it", async () => {
    for (const [outcome, count] of [["success", 1], ["criticalSuccess", 2]]) {
        fresh();
        const c = creature("Hit 'Em Hard");
        const [foe] = foes(`Club-${outcome}`);
        await live.playAbility(c.item, c.plan, c.t, [foe]);
        await attack(c.t, foe, c.weapon("Club"), outcome);
        assert.equal(cards().length, count, outcome);
        assert.deepEqual(c.t.actor.toggles, [], "its sheet's toggle never switched");
    }
    fresh();
    const c = creature("Hit 'Em Hard");
    const [foe] = foes("Thrown");
    const thrown = c.weapon("Club", true);
    await live.playAbility(c.item, c.plan, c.t, [foe]);
    await attack(c.t, foe, thrown, "criticalSuccess");
    assert.equal(cards().length, 0);
});

test("For Nirmathas!: both hits on one creature, the save; one miss, none; a Strike at another creature not counted", async () => {
    fresh();
    let c = creature("For Nirmathas!");
    const [a, b] = foes("NA", "NB");
    const axe = c.weapon("Battle Axe");
    await live.playAbility(c.item, c.plan, c.t, [a]);
    await attack(c.t, a, axe, "success");
    await attack(c.t, b, axe, "success");
    assert.match(warns.at(-1), /all against NA/);
    await attack(c.t, a, axe, "criticalSuccess");
    assert.deepEqual(c.t.actor.toggles, [], "its sheet's −2 is the GM's");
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

// (Recheck 105) Hidden creatures' degree cards whispered and locked; Bloody Assault's damage needs its Strike's weapon, the creature and its token,
// before the next attack — no spells, no allies; a creature swapped out of its token refused; Thunderous Tail ended by another ability.
test("recheck 105: privacy and lock; Bloody Assault evidence; replacement actor; Tail stopped early", async () => {
    fresh();
    let c = creature("Avalanche Pummel");
    const [secret] = foes("Secret5");
    secret.hidden = true;
    await live.playAbility(c.item, c.plan, c.t, [secret]);
    const sent = [];
    const create = ChatMessage.create;
    ChatMessage.create = async (data) => { sent.push(data); const m = { id: `s${sent.length}`, ...data, getFlag(id, key) { return this.flags[id][key]; }, async update() { return this; } }; posted.push(m); return m; };
    try { await attack(c.t, secret, c.weapon("Icicle Gouge"), "failure"); } finally { ChatMessage.create = create; }
    const card = sent.find((data) => data.flags?.[ID]?.card);
    assert.deepEqual(card.whisper, ["gm"]);
    assert.equal(card.flags[ID].card.plan.lockTargets, true);
    await assert.rejects(live.asGM(posted.find((m) => m.id?.startsWith("s") && m.flags?.[ID]?.card), "targets", null, { targetUuids: ["Token.Free"] }), /fixed/);

    const taken = (victim, weapon, { speaker = victim, lost = 5 } = {}) => live.seriesAfterDamage({ speaker: { scene: "t", token: speaker.id }, flags: { pf2e: { context: { type: "damage-taken" }, origin: weapon ? { uuid: weapon.uuid } : null, appliedDamage: { uuid: victim.actor.uuid, isHealing: false, updates: lost ? [{ path: "system.attributes.hp.value", value: lost }] : [] } } } });
    for (const mode of ["noOrigin", "resistedThenLater", "spell", "swap", "linked", "ally", "control"]) {
        fresh();
        c = creature("Bloody Assault");
        c.t.disposition = -1;
        const [a, b] = foes(`BA5-${mode}`, `BB5-${mode}`);
        for (const each of [a, b]) { each.uuid = `Scene.t.Token.${each.id}`; each.disposition = 1; }
        if (mode === "ally") b.disposition = -1;
        const axe = c.weapon("Orc Necksplitter");
        const spell = { name: "Ray", type: "spell", uuid: `Item.ray-${mode}`, actor: c.t.actor, system: { traits: { value: [] } } };
        items.set(spell.uuid, spell);
        const weapon = mode === "spell" ? spell : axe;
        await live.playAbility(c.item, c.plan, c.t, []);
        await attack(c.t, a, weapon, "success");
        if (mode === "resistedThenLater") await taken(a, axe, { lost: 0 });
        else await taken(a, mode === "noOrigin" ? null : axe);
        await attack(c.t, b, weapon, "success");
        if (mode === "swap") b.actor = tokenOf("Replacement5").actor;
        const twin = tokenOf(`Twin5-${mode}`);
        await taken(b, axe, { speaker: mode === "linked" ? twin : b });
        if (mode === "resistedThenLater") { await attack(c.t, a, axe, "success"); await taken(a, axe); }
        assert.equal(cards().length, mode === "control" ? 1 : 0, mode);
    }

    fresh();
    c = creature("For Nirmathas!");
    const [n] = foes("N5");
    await live.playAbility(c.item, c.plan, c.t, [n]);
    await attack(c.t, n, c.weapon("Battle Axe"), "success");
    const original = n.actor;
    n.actor = tokenOf("Replacement6").actor;
    await attack(c.t, n, c.weapon("Battle Axe"), "success");
    n.actor = original;
    assert.equal(cards().length, 0);
    assert.match(warns.at(-1), /all against N5/);

    fresh();
    c = creature("Thunderous Tail");
    const [x, y] = foes("TX5", "TY5");
    await live.playAbility(c.item, c.plan, c.t, []);
    await attack(c.t, x, c.weapon("Tail"), "success");
    await live.playAbility({ ...c.item, name: "Something Else" }, { builtin: "roll-option", option: "x", label: "x" }, c.t, []);
    await attack(c.t, y, c.weapon("Tail"), "success");
    assert.deepEqual(cards().map((card) => card.targets[0].name), ["TX5"], "the later tail Strike isn't part of it");
});

// (Recheck 105, found live) A Strike activity's card: its miss rows carry only a miss's own damage, never the hit's die.
test("Hit 'Em Hard's card: the 1d6 on its hit rows only", async () => {
    fresh();
    const c = creature("Hit 'Em Hard");
    const [foe] = foes("Rows");
    await live.playAbility(c.item, c.plan, c.t, [foe]);
    await attack(c.t, foe, c.weapon("Club"), "success");
    const rows = cards()[0].plan.resolution.outcomes;
    assert.deepEqual(Object.fromEntries(Object.entries(rows).map(([degree, row]) => [degree, row.damage.formulas?.map((f) => f.formula) ?? []])), { criticalSuccess: ["2*(1d6)[untyped]"], success: ["1d6[untyped]"], failure: [], criticalFailure: [] });
});
