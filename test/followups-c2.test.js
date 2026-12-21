// (Follow-up audit C2, 2026-12-20) Timers: Consume Poison, Thorned Armor, Temporal Eddies ×6, Designate Quarry, Brace Door ×2, Freeze Blade,
// Whispering Scythe, Scorn Fate, Whispers of Superiority ×2, Remove Face ×2 and Zagresh's Gaze, read from their pack text (test/fixtures/timers-c2.json).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const ID = "pf2e-automatic-ability-resolution";
const FIX = JSON.parse(fs.readFileSync(new URL("./fixtures/timers-c2.json", import.meta.url)));
const posted = [];
const warns = [];
const users = [{ id: "gm", isGM: true }];
const scene = { uuid: "Scene.t", id: "t", grid: { size: 100, distance: 5 }, tokens: [] };
const tokenOf = (name, x = 100, ac = 25) => {
    const actor = { uuid: `Actor.${name}`, name, type: "npc", traits: new Set(), system: { attributes: { hp: { value: 30, max: 30 }, ac: { value: ac } } }, itemTypes: { action: [], condition: [], effect: [] }, conditions: { active: [] }, isOfType: (kind) => kind === "creature" };
    return { id: name, uuid: `Scene.t.Token.${name}`, name, x, y: 0, width: 1, height: 1, elevation: 0, disposition: -1, parent: scene, actor, document: null };
};
const items = new Map();
const hooks = {};
Object.assign(globalThis, {
    Hooks: { on: (name, fn) => (hooks[name] ??= []).push(fn), callAll() {}, once() {} },
    ui: { notifications: { error() {}, warn: (text) => warns.push(text) } },
    game: { user: users[0], users: Object.assign(users, { activeGM: users[0] }), modules: { get: () => null }, messages: new Map(), time: { worldTime: 0 }, combat: null, combats: null },
    document: { getElementById: () => true, querySelectorAll: () => [] },
    canvas: { scene },
    Roll: class { constructor(formula) { this.formula = formula; } async evaluate() { return { total: 3, formula: this.formula, toMessage: async () => null }; } },
    ChatMessage: { getWhisperRecipients: () => users, getSpeaker: () => ({ alias: "GM" }), create: async (data) => { posted.push(data); return { id: `m${posted.length}`, ...data }; } },
    fromUuidSync: () => null,
    fromUuid: async (uuid) => items.get(uuid) ?? [...scene.tokens, ...scene.tokens.map((token) => token.actor)].find((each) => each.uuid === uuid) ?? null
});
globalThis.foundry = { applications: { api: { DialogV2: { confirm: async () => false } } } };
const live = await import("../scripts/live.js");
const { setUpRecurring } = await import("../scripts/recurring.js");
const { resolveSave } = await import("../../pf2e-resolution-core/src/index.js");
const { compileAbility } = await import("../src/compiler/index.js");
const cards = () => posted.filter((data) => data.flags?.[ID]?.card).map((data) => data.flags[ID].card);
const fresh = () => { posted.length = 0; warns.length = 0; };
const message = (data) => ({ id: data.id, ...data, flags: structuredClone(data.flags ?? {}), getFlag(scope, key) { return this.flags[scope]?.[key]; },
    async update(changes) { for (const [path, value] of Object.entries(changes)) { const keys = path.split("."); let at = this; for (const key of keys.slice(0, -1)) at = (at[key] ??= {}); at[keys.at(-1)] = value; } return this; } });

let round = 0;
// (An actor's Effects as documents: made, flagged, updated, deleted, found by id.)
function effectsOn(actor) {
    let next = 0;
    actor.items = actor.items ?? [];
    const list = actor.itemTypes.effect;
    const wrap = (data) => {
        const effect = { ...structuredClone(data), id: `e${++next}`, actor, parent: actor };
        effect.flags ??= {};
        effect.getFlag = (scope, key) => effect.flags[scope]?.[key];
        effect.setFlag = async (scope, key, value) => { (effect.flags[scope] ??= {})[key] = value; return effect; };
        effect.update = async (changes) => { for (const [path, value] of Object.entries(changes)) { const keys = path.split("."); let at = effect; for (const key of keys.slice(0, -1)) at = (at[key] ??= {}); at[keys.at(-1)] = value; } return effect; };
        effect.delete = async () => { const at = list.indexOf(effect); if (at >= 0) list.splice(at, 1); return effect; };
        return effect;
    };
    actor.createEmbeddedDocuments = async (_type, data) => { const made = data.map(wrap); list.push(...made); return made; };
    actor.deleteEmbeddedDocuments = async (_type, ids) => { const gone = list.filter((effect) => ids.includes(effect.id)); for (const effect of gone) list.splice(list.indexOf(effect), 1); return gone; };
    actor.items.get = (id) => list.find((effect) => effect.id === id) ?? null;
    actor.items.has = (id) => list.some((effect) => effect.id === id);
}
function creature(name) {
    const fix = FIX[name];
    const t = tokenOf(`${fix.creature.replace(/\W+/g, "")}${++round}`, 0);
    t.actor.rollOptions = { all: {}, damage: {} };
    t.actor.items = [
        ...fix.strikes.map((strike) => ({ type: "melee", name: strike.name, system: { traits: { value: strike.traits }, damageRolls: Object.fromEntries(strike.damage.map((roll, index) => [index, roll])) } })),
        ...fix.others.map((other) => ({ type: "action", name: other.name, system: { description: { value: other.description }, actionType: { value: "action" } } }))
    ];
    effectsOn(t.actor);
    const item = { type: "action", id: `${name.replace(/\W+/g, "")}${round}`, name: name.split(" | ")[0], uuid: `Item.c1-${round}`, actor: t.actor, flags: {},
        getFlag(scope, key) { return this.flags[scope]?.[key]; }, async setFlag(scope, key, value) { (this.flags[scope] ??= {})[key] = value; },
        system: { slug: null, actionType: { value: fix.actionType }, actions: { value: fix.actions }, traits: { value: fix.traits }, rules: fix.rules, description: { value: fix.description } } };
    items.set(item.uuid, item);
    const plan = compileAbility(item, { actor: t.actor, pack: fix.pack });
    scene.tokens = [t];
    const weapon = (strikeName, ranged = false) => {
        const own = fix.strikes.find((strike) => strike.name === strikeName);
        const w = { name: strikeName, type: "melee", uuid: `Item.${t.id}-${strikeName.replace(/\W+/g, "")}`, actor: t.actor, isRanged: ranged, system: { traits: { value: own?.traits ?? [] } } };
        items.set(w.uuid, w);
        return w;
    };
    return { t, item, plan, weapon };
}
const foes = (...names) => { const list = names.map((name, index) => { const token = tokenOf(name, 100 * (index + 1)); token.disposition = 1; effectsOn(token.actor); return token; }); scene.tokens.push(...list); return list; };
const attack = (src, target, weapon, outcome, total = 30, natural = 10) => live.cardsForRiders({ token: src, actor: src.actor, rolls: [{ total, dice: [{ total: natural }] }], flags: { pf2e: { origin: { uuid: weapon.uuid }, context: { type: "attack-roll", target: { token: target?.uuid ?? null }, outcome, options: [] } } } });
const notes = (plan, key = "success") => (plan.resolution.outcomes[key].noteEffects ?? []);
const useCore = () => { game.modules.get = (id) => (id === "pf2e-resolution-core" ? { api: { registry: { resolve: resolveSave } } } : null); };
// (Its card from the sheet's use, applied as the GM would — rolled first where it has a save.)
async function play(c, targets, degree = null) {
    await live.playAbility(c.item, c.plan, c.t, targets);
    const data = posted.filter((each) => each.flags?.[ID]?.card).at(-1);
    if (!data) return null;
    const card = message({ ...data, id: `p${posted.length}${round}` });
    game.messages.set(card.id, card);
    for (const target of card.flags[ID].card.targets) if (degree) Object.assign(target, { degree, total: 20, natural: 10 });
    await live.asGM(card, "apply", null, {});
    return card;
}

test("the timers read: each one's effect, how long it lasts and what ends it", () => {
    const c = (key) => creature(key).plan;
    const poison = c("Consume Poison | Poison Eater");
    assert.deepEqual(notes(poison).map((note) => [note.label, note.saveEnds, note.rules]), [["Consumed poison", { save: "flat", dc: 17 }, [{ key: "RollOption", domain: "damage", option: "consume-poison" }]]]);
    const thorns = c("Thorned Armor | The Foresworn");
    assert.deepEqual([thorns.resolution.check.statistic, thorns.resolution.check.against.value, thorns.targeting.target, notes(thorns, "failure")[0].text, notes(thorns, "criticalFailure")[0].text], ["reflex", 30, "the triggering creature", "It must succeed at a DC 5 flat check to move away from the Foresworn.", "It must succeed at a DC 10 flat check to move away from the Foresworn."]);
    for (const [key, dc] of [["Temporal Eddies | Time Archdragon", 46], ["Temporal Eddies | Time Dragon (Ancient)", 40], ["Temporal Eddies | Time Dragon (Adult, Spellcaster)", 34]]) {
        const [note] = notes(c(key));
        assert.deepEqual([note.label, note.duration], ["Afterimages", { mode: "fixed", value: 1, unit: "rounds", expiry: "turn-end", anchor: "source-turn" }], key);
        assert.match(note.text, new RegExp(`DC 15 flat check to target the dragon.*DC ${dc} Will save`));
    }
    const quarry = c("Designate Quarry | Eumenid");
    assert.deepEqual([quarry.targeting.target, notes(quarry)[0].label.replace(/\d+$/, ""), notes(quarry)[0].duration], ["1 creature", "Quarry of Eumenid", null]);
    assert.match(quarry.notes.join(" "), /Each day the quarry can attempt a DC 24 Will save/);
    const brace = c("Brace Door | Clockwork Door Warden");
    assert.deepEqual([notes(brace)[0].duration, brace.notes], [{ mode: "fixed", value: 1, unit: "rounds", expiry: "turn-start", anchor: "source-turn" }, ["This ends its turn."]]);
    const freeze = c("Freeze Blade | Graylok Gatebreaker");
    const rider = notes(freeze)[0].strikeRider;
    assert.deepEqual([notes(freeze)[0].duration.value, notes(freeze)[0].duration.unit, rider.strike, rider.plan.resolution.outcomes.success.effects], [1, "minutes", "Battle Axe", [{ kind: "condition", slug: "slowed", value: 1, duration: { mode: "unlimited", saveEnds: { save: "fortitude", dc: 23 } } }]]);
    const scythe = c("Whispering Scythe | Harlo Krant");
    assert.deepEqual([notes(scythe)[0].nextStrike, notes(scythe)[0].rules, scythe.requires, scythe.gateRequires], [{ strike: "Scythe" }, [{ key: "RollOption", domain: "damage", option: "whispering-scythe" }], "Krant is holding his scythe", true]);
    const scorn = c("Scorn Fate | Path Maiden");
    assert.deepEqual([scorn.resolution.check.against.value, notes(scorn, "failure")[0].label, notes(scorn, "criticalFailure")[0].label, notes(scorn, "success").length, scorn.trigger.immunity.duration], [32, "Cursed roll", "Cursed roll", 0, { value: 24, unit: "hours" }]);
    for (const key of ["Whispers of Superiority | Mateena Lumlin", "Whispers of Superiority | Gray Gardener Director General"]) {
        const whispers = c(key);
        assert.deepEqual([whispers.resolution.check.against.value, notes(whispers, "failure")[0].duration.unit, notes(whispers, "criticalFailure")[0].duration.unit, whispers.recipient], [39, "rounds", "minutes", { count: 1, living: false, within: 60, without: "frightened" }], key);
    }
    for (const [key, dc] of [["Remove Face | Noppera-bo Trickster", 17], ["Remove Face | Noppera-bo Occultist", 18]]) {
        const face = c(key);
        assert.deepEqual([face.resolution.check.against.value, face.resolution.outcomes.failure.effects.map((effect) => effect.value), face.resolution.outcomes.criticalFailure.effects.map((effect) => effect.value), face.requires, face.gateRequires, face.recipient.within], [dc, [1], [2], "It is Impersonating a creature with a face", true, 30], key);
    }
    const gaze = c("Zagresh's Gaze | Oracle of Zagresh");
    assert.deepEqual([gaze.targeting.target, gaze.resolution.check.against.value, notes(gaze)[0].duration.valueRoll, notes(gaze, "criticalSuccess").length, notes(gaze, "failure").length], ["self", 27, "1d4", 1, 0]);
});

test("Freeze Blade at the table: its minute's effect, each Battle Axe hit's slowed card (its Fortitude save at the creature's turns), not a miss or another Strike", async () => {
    users[0].isSelf = true;
    useCore();
    try {
        fresh();
        const c = creature("Freeze Blade | Graylok Gatebreaker");
        const [a] = foes("Frozen");
        await play(c, [c.t]);
        const [effect] = c.t.actor.itemTypes.effect;
        assert.deepEqual([effect?.system?.duration?.unit, effect?.flags?.[ID]?.strikeRider?.strike], ["minutes", "Battle Axe"]);
        fresh();
        await attack(c.t, a, c.weapon("Battle Axe"), "failure");
        await attack(c.t, a, c.weapon("Foot"), "success");
        assert.equal(cards().length, 0, "a miss, another Strike: nothing");
        await attack(c.t, a, c.weapon("Battle Axe"), "criticalSuccess");
        const slowed = cards().filter((card) => card.kind === "resolve");
        assert.deepEqual(slowed.map((card) => [card.targets.map((target) => target.name), card.plan.resolution.outcomes.success.effects[0].slug, card.plan.resolution.outcomes.success.effects[0].duration.saveEnds]), [[["Frozen"], "slowed", { save: "fortitude", dc: 23 }]]);
        // (Gone with its effect.)
        c.t.actor.itemTypes.effect.length = 0;
        fresh();
        await attack(c.t, a, c.weapon("Battle Axe"), "success");
        assert.equal(cards().length, 0);
    } finally { users[0].isSelf = undefined; game.modules.get = () => null; }
});

test("Whispering Scythe at the table: the GM confirms it holds its scythe; the soul's effect turns on its die until the next Scythe Strike — gone with a miss, or after that hit's damage roll", async () => {
    users[0].isSelf = true;
    useCore();
    const asked = [];
    foundry.applications.api.DialogV2.confirm = async ({ content }) => { asked.push(content); return asked.answer ?? false; };
    try {
        fresh();
        const c = creature("Whispering Scythe | Harlo Krant");
        const [a] = foes("Reaped");
        assert.equal(await play(c, [c.t]), null);
        assert.match(asked[0], /Krant is holding his scythe/);
        asked.answer = true;
        await play(c, [c.t]);
        const [soul] = c.t.actor.itemTypes.effect;
        assert.deepEqual([soul?.system?.rules, soul?.flags?.[ID]?.nextStrike?.strike], [[{ key: "RollOption", domain: "damage", option: "whispering-scythe" }], "Scythe"]);
        await attack(c.t, a, c.weapon("Fist"), "success");
        assert.equal(c.t.actor.itemTypes.effect.length, 1, "another Strike leaves it");
        await attack(c.t, a, c.weapon("Scythe"), "failure");
        assert.equal(c.t.actor.itemTypes.effect.length, 0, "a miss releases it");
        await play(c, [c.t]);
        const scythe = c.weapon("Scythe");
        await attack(c.t, a, scythe, "success");
        assert.equal(c.t.actor.itemTypes.effect.length, 1, "still there for the damage roll");
        const damage = (origin) => live.nextStrikeAfterDamage({ token: c.t, actor: c.t.actor, flags: { pf2e: { origin: { uuid: origin }, context: { type: "damage-roll", target: { token: a.uuid } } } } });
        await damage("Item.other");
        assert.equal(c.t.actor.itemTypes.effect.length, 1, "another weapon's damage leaves it");
        await damage(scythe.uuid);
        assert.equal(c.t.actor.itemTypes.effect.length, 0, "gone after that Strike's damage");
    } finally { users[0].isSelf = undefined; game.modules.get = () => null; foundry.applications.api.DialogV2.confirm = async () => false; }
});

test("Consume Poison at the table: its effect carries the extra die; at the end of each of its turns a DC 17 flat check card, a success ending it", async () => {
    users[0].isSelf = true;
    useCore();
    setUpRecurring();
    try {
        fresh();
        const c = creature("Consume Poison | Poison Eater");
        await play(c, [c.t]);
        const [effect] = c.t.actor.itemTypes.effect;
        assert.deepEqual([effect?.system?.rules, effect?.flags?.[ID]?.saveEnds?.save, effect?.flags?.[ID]?.saveEnds?.dc], [[{ key: "RollOption", domain: "damage", option: "consume-poison" }], "flat", 17]);
        fresh();
        const combatant = { actor: c.t.actor, token: c.t, tokenId: c.t.id, combat: { id: "cp", round: 1, turn: 0, started: true } };
        c.t.document = c.t;
        for (const fn of hooks["pf2e.endTurn"] ?? []) fn(combatant);
        await new Promise((resolve) => setTimeout(resolve, 20));
        const data = posted.find((each) => each.flags?.[ID]?.recurring ?? Object.values(each.flags?.[ID] ?? {}).some((value) => value?.kind === "recurring"));
        assert.ok(data, "its flat check card");
        assert.match(data.content, /DC 17 flat check against/);
        assert.match(data.content, /Roll the flat check/);
        const card = message({ ...data, id: `m${posted.indexOf(data) + 1}` });
        game.messages.set(card.id, card);
        for (const fn of hooks.createChatMessage ?? []) fn({ flags: { pf2e: { context: { identifier: `aar-recurring:${card.id}`, outcome: "success" } } }, rolls: [] });
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.equal(c.t.actor.itemTypes.effect.length, 0, "a success ends it");
    } finally { users[0].isSelf = undefined; game.modules.get = () => null; }
});

test("Whispers of Superiority, Remove Face and Zagresh's Gaze at the table: a frightened creature refused; the requirement confirmed first; the gaze's save on itself, its 1d4 rounds rolled", async () => {
    users[0].isSelf = true;
    useCore();
    const asked = [];
    foundry.applications.api.DialogV2.confirm = async ({ content }) => { asked.push(content); return asked.answer ?? false; };
    try {
        fresh();
        const w = creature("Whispers of Superiority | Mateena Lumlin");
        const [scared, calm] = foes("Scared", "Calm");
        scared.actor.hasCondition = (slug) => slug === "frightened";
        assert.equal(await play(w, [scared]), null);
        assert.match(warns.join(" "), /Scared is frightened/);
        await play(w, [calm], "failure");
        assert.deepEqual(calm.actor.itemTypes.effect.map((effect) => [effect.name, effect.system.duration.value, effect.system.duration.unit]), [["Whispers of Superiority: Scorns the frightened", 1, "rounds"]]);
        fresh();
        const f = creature("Remove Face | Noppera-bo Trickster");
        const [b] = foes("Faced");
        await live.playAbility(f.item, f.plan, f.t, [b]);
        assert.equal(posted.length, 1, "only the GM's note");
        assert.match(asked.at(-1), /Impersonating a creature with a face/);
        asked.answer = true;
        fresh();
        await live.playAbility(f.item, f.plan, f.t, [b]);
        assert.equal(cards().filter((card) => card.kind === "resolve").length, 1);
        fresh();
        const g = creature("Zagresh's Gaze | Oracle of Zagresh");
        await play(g, [], "success");
        const card = cards().find((each) => each.kind === "resolve");
        assert.deepEqual(card?.targets?.map((target) => target.name), [g.t.name]);
        assert.deepEqual(g.t.actor.itemTypes.effect.map((effect) => [effect.name, effect.system.duration.unit, effect.system.duration.value]), [["Zagresh's Gaze: Zagresh's Gaze", "rounds", 3]]);
    } finally { users[0].isSelf = undefined; game.modules.get = () => null; foundry.applications.api.DialogV2.confirm = async () => false; }
});
