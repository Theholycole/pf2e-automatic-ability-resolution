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
const recurringModule = await import("../scripts/recurring.js");
// (Its hooks once for the file.)
let recurringOn = false;
const setUpRecurring = () => { if (!recurringOn) recurringModule.setUpRecurring(); recurringOn = true; };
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

// (Astra's C2 holds, 2026-12-20.)
const gmLines = () => posted.filter((data) => !data.flags?.[ID]?.card).map((data) => data.content ?? "").join(" ");
async function endOfTurn(c, { hidden = false, hiddenLater = false, veto = false, outcome = "success" } = {}) {
    const { pressRecurring } = await import("../scripts/recurring.js");
    const [effect] = c.t.actor.itemTypes.effect;
    if (veto) effect.delete = async () => null;
    c.t.hidden = hidden;
    c.t.document = c.t;
    fresh();
    for (const fn of hooks["pf2e.endTurn"] ?? []) fn({ actor: c.t.actor, token: c.t, tokenId: c.t.id, combat: { id: "cp", round: 1, turn: 0, started: true } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const data = posted.find((each) => Object.values(each.flags?.[ID] ?? {}).some((value) => value?.kind === "recurring"));
    const card = message({ ...data, id: `m${posted.indexOf(data) + 1}` });
    game.messages.set(card.id, card);
    if (hiddenLater) c.t.hidden = true;
    let rolledWith = null;
    game.pf2e = { ...(game.pf2e ?? {}), CheckModifier: class {}, Check: { roll: async (_check, options) => { rolledWith = options; } } };
    await pressRecurring(card, "roll");
    for (const fn of hooks.createChatMessage ?? []) fn({ flags: { pf2e: { context: { identifier: `aar-recurring:${card.id}`, outcome } } }, rolls: [] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { card, data, rolledWith };
}

test("hold 1, Consume Poison: PF2e's own switch on its sheet left as it is, the GM told it carries the die anyway — at its use and again when the effect ends; nothing said when it's off", async () => {
    users[0].isSelf = true;
    useCore();
    setUpRecurring();
    try {
        for (const on of [true, false]) {
            fresh();
            const c = creature("Consume Poison | Poison Eater");
            const sheet = { type: "action", name: "Consume Poison", system: { rules: structuredClone(FIX["Consume Poison | Poison Eater"].rules) } };
            sheet.system.rules[0].value = on;
            c.t.actor.items.push(sheet);
            await play(c, [c.t]);
            assert.equal(/own switch for Consume Poison is on/.test(gmLines()), on, `at its use, switch ${on}`);
            assert.equal(sheet.system.rules[0].value, on, "never changed");
            await endOfTurn(c);
            assert.equal(c.t.actor.itemTypes.effect.length, 0);
            assert.equal(/own switch for Consume Poison is on/.test(gmLines()), on, `at its end, switch ${on}`);
        }
    } finally { users[0].isSelf = undefined; game.modules.get = () => null; }
});

test("hold 2, the flat check: a creature hidden when its card was posted, or since, rolls for the GMs; a removal refused doesn't say it ended", async () => {
    users[0].isSelf = true;
    useCore();
    setUpRecurring();
    try {
        const run = async (options) => { fresh(); const c = creature("Consume Poison | Poison Eater"); await play(c, [c.t]); return { c, ...(await endOfTurn(c, options)) }; };
        const open = await run({});
        assert.equal(open.rolledWith.messageMode, undefined);
        const hidden = await run({ hidden: true });
        assert.deepEqual([hidden.data.whisper?.length > 0, hidden.rolledWith.messageMode, hidden.rolledWith.rollMode], [true, "gm", "gmroll"]);
        const later = await run({ hiddenLater: true });
        assert.deepEqual([later.rolledWith.messageMode, later.rolledWith.rollMode], ["gm", "gmroll"]);
        assert.match(later.card.content, /rolled — the result is the GM/);
        assert.doesNotMatch(later.card.content, /it ends/);
        const veto = await run({ veto: true });
        assert.equal(veto.c.t.actor.itemTypes.effect.length, 1);
        assert.match(veto.card.content, /it should end, but its effect is still there — the GM removes it/);
        assert.match(gmLines(), /couldn't be removed — remove it by hand/);
        assert.doesNotMatch(gmLines(), /is free of/);
    } finally { users[0].isSelf = undefined; game.modules.get = () => null; }
});

test("hold 3, Freeze Blade: an expired effect rides nothing; two of its effects, one slowed card on one hit", async () => {
    users[0].isSelf = true;
    useCore();
    try {
        for (const [mode, expected] of [["expired", 0], ["systemExpired", 0], ["twice", 1]]) {
            fresh();
            const c = creature("Freeze Blade | Graylok Gatebreaker");
            const [a] = foes("A");
            await play(c, [c.t]);
            const [effect] = c.t.actor.itemTypes.effect;
            if (mode === "expired") effect.isExpired = true;
            if (mode === "systemExpired") effect.system.expired = true;
            if (mode === "twice") await play(c, [c.t]);
            fresh();
            await attack(c.t, a, c.weapon("Battle Axe"), "success");
            assert.equal(cards().length, expected, mode);
        }
    } finally { users[0].isSelf = undefined; game.modules.get = () => null; }
});

test("holds 3 and 4, Whispering Scythe: one soul at a time; damage without its weapon, token and target leaves it; an earlier hit never damaged releases it before the next Scythe Strike; refused writes told", async () => {
    users[0].isSelf = true;
    useCore();
    foundry.applications.api.DialogV2.confirm = async () => true;
    try {
        const setUp = async () => { fresh(); const c = creature("Whispering Scythe | Harlo Krant"); const [a, b] = foes("A", "B"); await play(c, [c.t]); fresh(); return { c, a, b, w: c.weapon("Scythe"), actor: c.t.actor }; };
        const damage = (s, target, extra = {}) => live.nextStrikeAfterDamage({ actor: s.actor, token: s.c.t, flags: { pf2e: { origin: { uuid: s.w.uuid }, context: { type: "damage-roll", target: { token: target.uuid } } } }, ...extra });
        // (One at a time.)
        let s = await setUp();
        await play(s.c, [s.c.t]);
        assert.equal(s.actor.itemTypes.effect.length, 1);
        // (No evidence: only the actor.)
        s = await setUp();
        await attack(s.c.t, s.a, s.w, "success");
        await live.nextStrikeAfterDamage({ actor: s.actor, flags: { pf2e: { context: { type: "damage-roll" } } } });
        assert.equal(s.actor.itemTypes.effect.length, 1, "unrelated damage leaves it");
        await damage(s, s.b);
        assert.equal(s.actor.itemTypes.effect.length, 1, "another target's damage leaves it");
        await damage(s, s.a);
        assert.equal(s.actor.itemTypes.effect.length, 0);
        // (A hit at A never damaged, then a Scythe Strike at B.)
        s = await setUp();
        await attack(s.c.t, s.a, s.w, "success");
        await attack(s.c.t, s.b, s.w, "success");
        assert.equal(s.actor.itemTypes.effect.length, 0, "gone before B's damage");
        assert.match(gmLines(), /the earlier Scythe hit's damage was never rolled/);
        // (Refused writes.)
        s = await setUp();
        s.actor.deleteEmbeddedDocuments = async () => [];
        await attack(s.c.t, s.a, s.w, "failure");
        assert.equal(s.actor.itemTypes.effect.length, 1);
        assert.match(gmLines(), /couldn't be removed; remove it by hand/);
        assert.doesNotMatch(gmLines(), /missed — gone/);
        s = await setUp();
        s.actor.itemTypes.effect[0].setFlag = async () => null;
        await attack(s.c.t, s.a, s.w, "success");
        assert.match(gmLines(), /couldn't tie it to that Scythe hit/);
        s = await setUp();
        await attack(s.c.t, s.a, s.w, "success");
        s.actor.deleteEmbeddedDocuments = async () => [];
        await damage(s, s.a);
        assert.equal(s.actor.itemTypes.effect.length, 1);
        assert.match(gmLines(), /damage is rolled, but its effect couldn't be removed/);
    } finally { users[0].isSelf = undefined; game.modules.get = () => null; foundry.applications.api.DialogV2.confirm = async () => false; }
});

test("hold 5: Remove Face's printed save option to PF2e's save; Scorn Fate's creature it can see in its notes", () => {
    for (const key of ["Remove Face | Noppera-bo Trickster", "Remove Face | Noppera-bo Occultist"]) assert.deepEqual(creature(key).plan.saveOptions, ["inflicts:frightened"], key);
    assert.match(creature("Scorn Fate | Path Maiden").plan.notes.join(" "), /Only a creature it can see\./);
    assert.equal(creature("Whispers of Superiority | Mateena Lumlin").plan.saveOptions, undefined);
});

test("recheck 2 (Astra's races): two Whispering Scythe cards applied together make one soul; damage fed while its hit's mark is being written takes it once; an effect a module refused is reported, not counted", async () => {
    users[0].isSelf = true;
    useCore();
    foundry.applications.api.DialogV2.confirm = async () => true;
    const delay = () => new Promise((resolve) => setTimeout(resolve, 15));
    try {
        for (const mode of ["sequential", "parallel", "veto", "lateMark"]) {
            fresh();
            const c = creature("Whispering Scythe | Harlo Krant");
            const [a] = foes("A");
            const actor = c.t.actor;
            const make = actor.createEmbeddedDocuments;
            actor.createEmbeddedDocuments = async (...args) => { await delay(); return mode === "veto" ? [] : make(...args); };
            const open = async (id) => { await live.playAbility(c.item, c.plan, c.t, [c.t]); const card = message({ ...posted.filter((data) => data.flags?.[ID]?.card).at(-1), id }); game.messages.set(id, card); return card; };
            const x = await open(`x${mode}`);
            const y = await open(`y${mode}`);
            const apply = (card) => live.asGM(card, "apply", null, {});
            if (mode === "parallel") await Promise.all([apply(x), apply(y)]);
            else { await apply(x); if (mode === "sequential") await apply(y); }
            if (mode === "lateMark") {
                const [effect] = actor.itemTypes.effect;
                const w = c.weapon("Scythe");
                const original = effect.setFlag;
                let signal;
                const begun = new Promise((resolve) => { signal = resolve; });
                effect.setFlag = async (...args) => { signal(); await delay(); return original(...args); };
                const strike = attack(c.t, a, w, "success");
                await begun;
                await live.nextStrikeAfterDamage({ actor, token: c.t, flags: { pf2e: { origin: { uuid: w.uuid }, context: { type: "damage-roll", target: { token: a.uuid } } } } });
                await strike;
                assert.equal(actor.itemTypes.effect.length, 0, "the matching damage took it");
                assert.doesNotMatch(gmLines(), /couldn't tie/);
                continue;
            }
            const results = [...x.flags[ID].card.results, ...(y.flags[ID].card.results ?? [])].join(" | ");
            if (mode === "veto") {
                assert.equal(actor.itemTypes.effect.length, 0);
                assert.match(results, /didn't get "A soul in the scythe" — its effect wasn't made/);
                assert.doesNotMatch(results, /gets a note/);
            } else {
                assert.equal(actor.itemTypes.effect.length, 1, mode);
                assert.match(results, /already holds one for Whispering Scythe/, mode);
                assert.equal((results.match(/gets a note/g) ?? []).length, 1, mode);
            }
        }
        for (const key of ["Consume Poison | Poison Eater", "Freeze Blade | Graylok Gatebreaker"]) {
            fresh();
            const c = creature(key);
            c.t.actor.createEmbeddedDocuments = async () => [];
            const card = await play(c, [c.t]);
            assert.equal(c.t.actor.itemTypes.effect.length, 0);
            assert.match(card.flags[ID].card.results.join(" "), /its effect wasn't made/, key);
            assert.doesNotMatch(card.flags[ID].card.results.join(" "), /gets a note/, key);
        }
    } finally { users[0].isSelf = undefined; game.modules.get = () => null; foundry.applications.api.DialogV2.confirm = async () => false; }
});

test("Whispering Scythe: damage arriving during the weapon or victim lookup consumes only the matching soul", async () => {
    const lookup = globalThis.fromUuid;
    const confirm = foundry.applications.api.DialogV2.confirm;
    const moduleFor = game.modules.get;
    const self = users[0].isSelf;
    users[0].isSelf = true;
    useCore();
    foundry.applications.api.DialogV2.confirm = async () => true;
    try {
        for (const delayed of ["weapon", "victim"]) {
            fresh();
            const c = creature("Whispering Scythe | Harlo Krant");
            const [a, b] = foes("Struck", "Other");
            const weapon = c.weapon("Scythe");
            const actor = c.t.actor;
            await play(c, [c.t]);
            assert.equal(actor.itemTypes.effect.length, 1);
            const damage = (target) => live.nextStrikeAfterDamage({ actor, token: c.t, flags: { pf2e: {
                origin: { uuid: weapon.uuid }, context: { type: "damage-roll", target: { token: target.uuid } }
            } } });
            let release, started;
            const gate = new Promise((resolve) => { release = resolve; });
            const waiting = new Promise((resolve) => { started = resolve; });
            globalThis.fromUuid = async (uuid) => {
                if (uuid === (delayed === "weapon" ? weapon.uuid : a.uuid)) { started(); await gate; }
                return lookup(uuid);
            };
            const strike = attack(c.t, a, weapon, "success");
            await waiting;
            const other = damage(b);
            const matching = damage(a);
            release();
            await Promise.all([strike, other, matching]);
            globalThis.fromUuid = lookup;
            assert.equal(actor.itemTypes.effect.length, 0, delayed);
            assert.doesNotMatch(gmLines(), /couldn't tie/);
        }
    } finally {
        globalThis.fromUuid = lookup;
        users[0].isSelf = self;
        game.modules.get = moduleFor;
        foundry.applications.api.DialogV2.confirm = confirm;
    }
});
