// (Follow-up audit C3, 2026-12-20) Movement: Running Poison Strike, Amondi's Cruel Shiv, Gaseous Smash, Powerful Leap, Knuckle Knock, Phalanx
// Charge, Blazing-Talon Surge ×2, Dirty Trick ×2, Torch and Go, Unified Timeline ×3 and Puncturing Charge, read from their pack text
// (test/fixtures/movement-c3.json).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const ID = "pf2e-automatic-ability-resolution";
const FIX = JSON.parse(fs.readFileSync(new URL("./fixtures/movement-c3.json", import.meta.url)));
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
const asked = [];
globalThis.foundry = { applications: { api: { DialogV2: { confirm: async ({ content } = {}) => { asked.push(String(content ?? "")); return Boolean(asked.answer); } } } } };
const live = await import("../scripts/live.js");
const recurringModule = await import("../scripts/recurring.js");
// (Its hooks once for the file.)
let recurringOn = false;
const setUpRecurring = () => { if (!recurringOn) recurringModule.setUpRecurring(); recurringOn = true; };
const { resolveSave } = await import("../../pf2e-resolution-core/src/index.js");
const { compileAbility, compileBasicActions } = await import("../src/compiler/index.js");
// (PF2e's own Grapple, for Blazing-Talon Surge's Grab: the installed system's actions pack.)
const BASIC = compileBasicActions((await (await import("../tools/leveldb.mjs")).readDocuments(`${process.env.HOME}/.local/share/FoundryVTT/Data/systems/pf2e/packs/actions`)).filter((doc) => doc.collection === "items"));
const cards = () => posted.filter((data) => data.flags?.[ID]?.card).map((data) => data.flags[ID].card);
const fresh = () => { posted.length = 0; warns.length = 0; asked.length = 0; };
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
    const plan = compileAbility(item, { actor: t.actor, pack: fix.pack, basicActions: BASIC });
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
const useCore = () => { game.modules.get = (id) => (id === "pf2e-resolution-core" ? { api: { registry: { resolve: resolveSave } } } : null); };
const taken = (victim, weapon, lost = 5) => live.seriesAfterDamage({ token: victim, flags: { pf2e: { context: { type: "damage-taken" }, origin: { uuid: weapon.uuid }, appliedDamage: { uuid: victim.actor.uuid, isHealing: false, updates: lost ? [{ path: "system.attributes.hp.value", value: lost }] : [] } } } });
const gmLines = () => posted.filter((data) => !data.flags?.[ID]?.card).map((data) => data.content ?? "").join(" ");
const rows = (plan) => Object.fromEntries(Object.entries(plan.resolution.outcomes).map(([key, row]) => [key, [row.damage?.multiplier ?? row.damage?.formulas?.map((each) => each.formula) ?? null, ...(row.effects ?? []).map((effect) => effect.slug)]]));

test("the movement readings: the Strike or check after the move, its extras, and what's left to the GM", () => {
    const c = (key) => creature(key).plan;
    const poison = c("Running Poison Strike | Scarlet Triad Poisoner");
    assert.deepEqual([poison.builtin, poison.strike, poison.strikeRanged, poison.onHit.damage, poison.onHit.unlessType, poison.nativeToggle], ["strike-activity", null, false, ["2d8[poison]"], "poison", undefined]);
    assert.match(poison.notes.join(" "), /Three times per day\..*switch adds 2d6 poison — not what's printed; leave it off/);
    const shiv = c("Amondi's Cruel Shiv | Amondi");
    assert.deepEqual([shiv.strike, shiv.onHit.damage, shiv.onHit.conditions], ["ghostly weapon", ["3d6[persistent,bleed]"], [{ slug: "sickened", value: 1, duration: null }]]);
    assert.match(shiv.notes[0], /through the target's space; this movement doesn't trigger reactions/);
    const smash = c("Gaseous Smash | Rotbomber");
    assert.deepEqual([smash.strike, smash.onHit.damage, smash.nativeToggle, smash.countsAs], ["necrotic pustule", [], { domain: "all", option: "gaseous-smash" }, 2]);
    const leap = c("Powerful Leap | Akila Stormheel");
    assert.deepEqual([leap.strike, leap.anyStrike, leap.onHit.damage, leap.sheetToggle], [null, true, ["8[bludgeoning]"], { domain: "damage", option: "powerful-leap" }]);
    const knock = c("Knuckle Knock | Glaz Nixbrix");
    assert.deepEqual([knock.strike, knock.onHit.damage, knock.onHit.withSource, knock.onHit.save.resolution.sharedDamage, knock.onHit.save.resolution.outcomes.success.damage.multiplier], ["buzz-saw knuckles", [], true, { rollOnce: true, components: [{ id: "0", formula: "1d6[fire]", type: null, category: null }] }, 1]);
    for (const key of ["Blazing-Talon Surge | Meleeka Sanvara (1-2)", "Blazing-Talon Surge | Meleeka Sanvara (3-4)"]) {
        const surge = c(key);
        assert.deepEqual([surge.strike, surge.onHit.damage, surge.nativeToggle, surge.requires, surge.gateRequires, surge.hitGate], ["fire talon", ["1d4[fire]"], undefined, "It is in Mastered Rain of Embers Stance", true, "enemy-in-reach"], key);
        // (Astra's C3 recheck, PF2e's Grab: a Grapple after the hit — its own check against Fortitude DC, free, optional, no multiple attack penalty,
        // locked to the creature hit; failure nothing, success grabbed, critical success restrained.)
        const grab = surge.onHit.save;
        assert.deepEqual([grab.source.name, grab.activation.time, grab.trigger.cost, grab.trigger.optional, grab.trigger.map, grab.lockTargets, grab.resolution.check.against?.statistic ?? grab.resolution.check.against], ["Grab", "free", "free", true, false, true, "fortitude"], key);
        const slugs = (row) => (row.effects ?? []).map((effect) => effect.slug ?? effect.kind);
        assert.deepEqual([slugs(grab.resolution.outcomes.failure), slugs(grab.resolution.outcomes.success), slugs(grab.resolution.outcomes.criticalSuccess)], [[], ["grabbed"], ["restrained"]], key);
    }
    for (const [key, type, precision] of [["Dirty Trick | Bandit Disciple (1-2)", "fire", 1], ["Dirty Trick | Bandit Disciple (3-4)", "piercing", 2]]) {
        const trick = c(key);
        assert.deepEqual(trick.resolution.check, { roll: "skill", statistic: "deception", against: { dc: "target", statistic: "perception" } }, key);
        assert.deepEqual(rows(trick), { criticalSuccess: [[`1d4[${type}]`, `${precision}[precision,${type}]`], "blinded"], success: [[`1d4[${type}]`], "blinded"], failure: [0], criticalFailure: [0] }, key);
        assert.equal(trick.resolution.outcomes.success.effects[0].duration.value, 1);
        assert.match(trick.resolution.outcomes.criticalFailure.manualInstructions[0], /drops their pouch of fine sand/);
        assert.deepEqual([trick.requires, trick.gateRequires, trick.recipient], ["It is holding a pouch of fine sand", true, { count: 1, living: false, within: 5, enemy: true }], key);
    }
    const torch = c("Torch and Go | Burnbearer");
    assert.deepEqual([torch.strike, torch.series.count, torch.series.perVictim.gate, torch.series.perVictim.plan.resolution.outcomes.success.damage.formulas, torch.requires], ["torch", 1, "damaged", [{ formula: "1[persistent,fire]" }], "It is flanking a creature"]);
    for (const [key, dc] of [["Unified Timeline | Ancient One (The Ashen Man's Anger)", 42], ["Unified Timeline | The Ashen Man", 46], ["Unified Timeline | Ancient One", 42]]) {
        const time = c(key);
        assert.deepEqual([time.resolution.check.statistic, time.resolution.check.against.value, time.targeting.target, time.recipient.within], ["will", dc, "the triggering creature", 10], key);
        // (C3-move-manual: placed from the card after Apply.)
        assert.match(time.resolution.outcomes.failure.manualInstructions[0], /teleported: place it from the card — an empty square within 10 feet/);
        assert.deepEqual(time.teleportAfter, { feet: 10 });
        assert.deepEqual([time.resolution.outcomes.success.manualInstructions, time.resolution.outcomes.criticalFailure.manualInstructions.length], [undefined, 1]);
    }
    for (const [key, area, dc, damage, need] of [["Phalanx Charge | Skeleton Infantry", 10, 27, "(3d8+7)[piercing]", "It is in a phalanx"], ["Puncturing Charge | Aurochs Herd", 5, 22, "(3d8+8)[piercing]", "It has formed a Circle of Horns"]]) {
        const charge = c(key);
        assert.deepEqual([charge.targeting.around, charge.targeting.foes], [true, true], key);
        assert.deepEqual([charge.targeting.area, charge.resolution.check.statistic, charge.resolution.check.basic, charge.resolution.check.against.value, charge.resolution.sharedDamage.components[0].formula, charge.requires, charge.gateRequires], [{ type: "emanation", value: area }, "reflex", true, dc, damage, need, true], key);
        assert.deepEqual(rows(charge), { criticalSuccess: [0], success: [0.5], failure: [1, "prone"], criticalFailure: [2, "prone"] }, key);
    }
});

test("at the table: Running Poison Strike's 2d8 poison on a melee hit, not the crossbow; Knuckle Knock's blast its own card on a critical hit, undoubled; Torch and Go's fire only on a hit that damaged", async () => {
    users[0].isSelf = true;
    useCore();
    try {
        fresh();
        let c = creature("Running Poison Strike | Scarlet Triad Poisoner");
        let [a] = foes("A");
        await live.playAbility(c.item, c.plan, c.t, [a]);
        fresh();
        await attack(c.t, a, c.weapon("Crossbow", true), "success");
        assert.equal(cards().length, 0, "the crossbow isn't its melee Strike");
        await live.playAbility(c.item, c.plan, c.t, [a]);
        fresh();
        await attack(c.t, a, c.weapon("Shortsword"), "success");
        const hit = cards().find((card) => card.targets?.some((target) => target.name === "A"));
        assert.ok(hit, "its hit's card");
        assert.deepEqual(hit.plan.resolution.outcomes.success.damage.formulas.map((each) => each.formula), ["2d8[poison]"]);
        fresh();
        c = creature("Knuckle Knock | Glaz Nixbrix");
        [a] = foes("K");
        // (C3-move-manual recheck: its first move not placed from its card, the GM says no — nothing from its Strike.)
        await live.playAbility(c.item, c.plan, c.t, [a]);
        fresh();
        await attack(c.t, a, c.weapon("Buzz-Saw Knuckles"), "criticalSuccess");
        assert.equal(cards().length, 0);
        assert.match(asked.at(-1), /move wasn't placed from its card/);
        asked.answer = true;
        await live.playAbility(c.item, c.plan, c.t, [a]);
        fresh();
        await attack(c.t, a, c.weapon("Buzz-Saw Knuckles"), "criticalSuccess");
        asked.answer = false;
        const crit = cards()[0];
        // (Its blast card, automatic: the one shared 1d6 fire, never doubled by the Strike's critical hit.)
        assert.deepEqual([crit?.plan.resolution.check.roll, crit?.plan.resolution.sharedDamage.components[0].formula, crit?.plan.resolution.outcomes.success.damage.multiplier], ["automatic", "1d6[fire]", 1]);
        fresh();
        c = creature("Torch and Go | Burnbearer");
        const [d, e] = foes("Damaged", "Resisted");
        asked.answer = true;
        await live.playAbility(c.item, c.plan, c.t, [d]);
        fresh();
        const torch = c.weapon("Torch");
        await attack(c.t, d, torch, "success");
        await taken(d, torch);
        assert.deepEqual(cards().map((card) => card.targets.map((target) => target.name).join("+")), ["Damaged"]);
        await live.playAbility(c.item, c.plan, c.t, [e]);
        fresh();
        await attack(c.t, e, torch, "success");
        await taken(e, torch, 0);
        assert.equal(cards().length, 0, "no damage, no fire");
    } finally { users[0].isSelf = undefined; game.modules.get = () => null; asked.answer = false; }
});

test("at the table: what it needs first, confirmed by the GM (no card on a no); Dirty Trick's check at one adjacent creature; Unified Timeline's save at the triggering creature with its teleport instruction", async () => {
    users[0].isSelf = true;
    useCore();
    try {
        fresh();
        let c = creature("Dirty Trick | Bandit Disciple (1-2)");
        const [a, far] = foes("Near", "Far");
        asked.answer = false;
        await live.playAbility(c.item, c.plan, c.t, [a]);
        assert.equal(cards().length, 0);
        assert.match(asked.join(" "), /holding a pouch of fine sand/);
        asked.answer = true;
        fresh();
        await live.playAbility(c.item, c.plan, c.t, [far]);
        assert.match(warns.join(" "), /Far/);
        fresh();
        await live.playAbility(c.item, c.plan, c.t, [a]);
        assert.deepEqual(cards().map((card) => [card.targets.map((target) => target.name), card.check?.statistic ?? card.plan.resolution.check.statistic]), [[["Near"], "deception"]]);
        fresh();
        c = creature("Phalanx Charge | Skeleton Infantry");
        const [p, q] = foes("P", "Q");
        asked.answer = false;
        await live.playAbility(c.item, c.plan, c.t, [p, q]);
        assert.equal(cards().length, 0);
        asked.answer = true;
        await live.playAbility(c.item, c.plan, c.t, [p, q]);
        assert.deepEqual(cards().map((card) => card.targets.map((target) => target.name)), [["P", "Q"]]);
        fresh();
        c = creature("Unified Timeline | The Ashen Man");
        const [m] = foes("Mover");
        await live.playAbility(c.item, c.plan, c.t, [m]);
        const card = cards()[0];
        assert.deepEqual([card?.targets.map((target) => target.name), card?.plan.resolution.check.against.value], [["Mover"], 46]);
    } finally { users[0].isSelf = undefined; game.modules.get = () => null; asked.answer = false; }
});

test("Astra's C3 review: precision inside its type's instance; a poison Strike gets no more poison; any Strike for Powerful Leap; Dirty Trick only at an enemy; Blazing-Talon Surge only at an enemy in reach, then its Grab card; Knuckle Knock's one blast at both; the troops' area its own enemies around it", async () => {
    assert.deepEqual(live.damageParts([{ amount: 3, type: "fire" }, { amount: 1, type: "fire", category: "precision" }]), ["(3 + 1[precision])[fire]"]);
    assert.deepEqual(live.damageParts([{ amount: 2, type: "piercing", category: "precision" }]), ["(2[precision])[piercing]"]);
    assert.deepEqual(live.damageParts([{ amount: 4, type: "fire", category: "persistent" }, { amount: 1, type: "fire", category: "precision" }]), ["4[persistent,fire]", "(1[precision])[fire]"]);
    users[0].isSelf = true;
    useCore();
    try {
        fresh();
        let c = creature("Running Poison Strike | Scarlet Triad Poisoner");
        let [a] = foes("A");
        const venom = c.weapon("Shortsword");
        venom.system.damageRolls = { one: { damage: "1d6", damageType: "poison" } };
        await live.playAbility(c.item, c.plan, c.t, [a]);
        fresh();
        await attack(c.t, a, venom, "success");
        assert.equal(cards().length, 0);
        assert.match(gmLines(), /already deals poison damage/);
        fresh();
        c = creature("Powerful Leap | Akila Stormheel");
        [a] = foes("L");
        await live.playAbility(c.item, c.plan, c.t, [a]);
        fresh();
        await attack(c.t, a, c.weapon("Composite Longbow", true), "success");
        assert.equal(cards().length, 1, "its bow's hit too");
        fresh();
        c = creature("Dirty Trick | Bandit Disciple (1-2)");
        const friend = tokenOf("Friend", 100);
        scene.tokens.push(friend);
        asked.answer = true;
        await live.playAbility(c.item, c.plan, c.t, [friend]);
        assert.equal(cards().length, 0);
        assert.match(warns.join(" "), /Friend isn't an enemy/);
        for (const [x, expected] of [[2400, 0], [100, 2]]) {
            fresh();
            c = creature("Blazing-Talon Surge | Meleeka Sanvara (1-2)");
            const foe = tokenOf(`Foe${x}`, x);
            foe.disposition = 1;
            scene.tokens.push(foe);
            await live.playAbility(c.item, c.plan, c.t, [foe]);
            fresh();
            await attack(c.t, foe, c.weapon("Fire Talon"), "success");
            assert.equal(cards().length, expected, `at ${x}`);
            if (expected) assert.deepEqual(cards().map((card) => [card.plan.resolution.check.roll, card.plan.resolution.outcomes.success.effects?.[0]?.slug ?? card.plan.resolution.outcomes.success.damage?.formulas?.[0]?.formula, card.targets.map((target) => target.name)]), [[cards()[0].plan.resolution.check.roll, "1d4[fire]", [foe.name]], ["skill", "grabbed", [foe.name]]]);
            else assert.match(gmLines(), /isn't an enemy within its melee reach/);
        }
        fresh();
        c = creature("Knuckle Knock | Glaz Nixbrix");
        [a] = foes("Knocked");
        await live.playAbility(c.item, c.plan, c.t, [a]);
        fresh();
        await attack(c.t, a, c.weapon("Buzz-Saw Knuckles"), "criticalSuccess");
        assert.deepEqual(cards().map((card) => card.targets.map((target) => target.name)), [["Knocked", c.t.name]]);
        for (const key of ["Phalanx Charge | Skeleton Infantry", "Puncturing Charge | Aurochs Herd"]) {
            fresh();
            c = creature(key);
            const ally = tokenOf(`Ally-${key}`, 100);
            const far = tokenOf(`Far-${key}`, 2400);
            const near = tokenOf(`Near-${key}`, 100);
            far.disposition = 1;
            near.disposition = 1;
            scene.tokens.push(ally, far, near);
            await live.playAbility(c.item, c.plan, c.t, [ally, far]);
            assert.deepEqual(cards().map((card) => card.targets.map((target) => target.name)), [[`Near-${key}`]], key);
        }
    } finally { users[0].isSelf = undefined; game.modules.get = () => null; asked.answer = false; }
});

// (C3-move-manual recheck, Astra: Gaseous Smash's sheet switch armed at use — off again before any damage when its Leap wasn't made first, or
// its Strike went at another creature.)
test("Gaseous Smash: its switched-on bonus back off when its Leap wasn't made, or its Strike is at another creature", async () => {
    users[0].isSelf = true;
    useCore();
    try {
        for (const wrongTarget of [false, true]) {
            fresh();
            const c = creature(Object.keys(FIX).find((key) => key.startsWith("Gaseous Smash")));
            if (!c.plan.nativeToggle) return;
            c.t.actor.toggleRollOption = async (domain, option, _id, value) => { (c.t.actor.rollOptions[domain] ??= {})[option] = value; };
            const [a, b] = foes("Victim", "Other");
            await live.playAbility(c.item, c.plan, c.t, [a]);
            const { domain, option } = c.plan.nativeToggle;
            assert.equal(c.t.actor.rollOptions[domain]?.[option], true, "armed at use");
            fresh();
            asked.answer = false;
            await attack(c.t, wrongTarget ? b : a, c.weapon(c.plan.strike.replace(/\b\w/g, (letter) => letter.toUpperCase())), "success");
            assert.equal(c.t.actor.rollOptions[domain]?.[option], false, wrongTarget ? "another creature" : "no Leap first");
            assert.equal(cards().length, 0);
        }
    } finally { users[0].isSelf = undefined; game.modules.get = () => null; asked.answer = false; }
});
