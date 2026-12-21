// (Follow-up audit C4, 2026-12-20) Reaction timing: Sudden Throw, Gut Shot, Gruesome Strike, Retributive Glare, My Fight!, Felling Ambush,
// Retaliate, Vomit, Counter-Charge, Nauseating Glyphs, Trigger Memory, and Voltaic Surge ×2 kept, read from their pack text
// (test/fixtures/reactions-c4.json).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const ID = "pf2e-automatic-ability-resolution";
const FIX = JSON.parse(fs.readFileSync(new URL("./fixtures/reactions-c4.json", import.meta.url)));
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
        ...fix.others.map((other) => ({ type: "action", name: other.name, system: { description: { value: other.description }, actionType: { value: other.actionType ?? "action" } } }))
    ];
    effectsOn(t.actor);
    const item = { type: "action", id: `${name.replace(/\W+/g, "")}${round}`, name: name.split(" | ")[0], uuid: `Item.c4-${round}`, actor: t.actor, flags: {},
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


const auras = await import("../src/live/auras.js");

test("the reaction-timing readings, each from its printed words", () => {
    const c = (key) => creature(key).plan;
    const pick = (plan, ...keys) => keys.map((key) => key.split(".").reduce((at, part) => at?.[part], plan));
    const throwIt = c("Sudden Throw | Carman Rajani");
    assert.deepEqual(pick(throwIt, "builtin", "strike", "strikeRanged", "strikeAssist", "atUse.0.resolution.check", "atUse.0.recipient"), ["strike-activity", "ranged", true, true, { roll: "save", statistic: "perception", basic: false, against: { dc: "fixed", value: 22 } }, { count: 1 }]);
    assert.deepEqual(throwIt.atUse[0].resolution.outcomes.failure.effects[0].scope, { against: "actor", attacks: "any", uses: 1 });
    assert.deepEqual(throwIt.atUse[0].resolution.outcomes.success.effects, []);
    const gut = c("Gut Shot | Powderkeg Punk Gunner");
    assert.deepEqual(pick(gut, "strike", "requires", "gateRequires", "atUse.0.recipient", "atUse.1.self", "atUse.1.resolution.outcomes.success.damage.formulas.0.formula"), ["flintlock pistol", "The gunner is flanked by two or more creatures and the gunner's pistol is loaded", true, { count: 1, within: 5 }, true, "1d4[piercing]"]);
    const grue = c("Gruesome Strike | Hellknight Paralictor");
    assert.deepEqual(pick(grue, "anyStrike", "gateRequires", "onHit.damage", "onHit.save.resolution.check.against.value", "strikeImmunity.duration", "strikeImmunity.degrees"), [true, true, ["3[spirit]"], 40, { value: 24, unit: "hours" }, ["criticalSuccess", "success", "failure", "criticalFailure"]]);
    assert.deepEqual(grue.onHit.save.resolution.outcomes.failure.effects.map((effect) => [effect.slug, effect.value]), [["drained", 1]]);
    const glare = c("Retributive Glare | Fiendish Viro Ahala");
    assert.deepEqual(pick(glare, "strike", "trigger", "onHit.damage", "onHit.criticalDamage"), ["flaming gaze", { event: "hit-by", reaction: true, melee: false, within: 60, confirm: "Did that creature damage it?" }, [], ["1d8[persistent,fire]"]]);
    const fight = c("My Fight! | Exthenios");
    assert.deepEqual(pick(fight, "strikes", "requires", "onHit.saveOn", "onHit.save.resolution.check.against.value", "onHit.criticalSave.resolution.check.against.value", "onHit.save.resolution.check.statistic"), [["aerekostes", "void bolt"], "Exthenios has a creature under the effects of Engaging Duel", "success", 7, 12, "flat"]);
    assert.match(fight.onHit.save.resolution.outcomes.failure.manualInstructions[0], /disrupted/);
    const ambush = c("Felling Ambush | Ambush Copse");
    assert.deepEqual(pick(ambush, "strike", "requires", "onHit.save.resolution.check.against.value", "onHit.save.saveOptions"), ["log", "The ambush copse is disguised as trees or logs", 30, ["inflicts:prone"]]);
    const retaliate = c("Retaliate | Thorn Guardian");
    assert.deepEqual(pick(retaliate, "strike", "trigger.event", "trigger.allies", "trigger.within", "onHit.damage"), ["briar", "attacked", true, "reach", []]);
    assert.ok(retaliate.nativeToggle, "its sheet's own Retaliate switch, which adds exactly the 2d6 bleed");
    const vomit = c("Vomit | Captured Dezullon");
    assert.deepEqual(pick(vomit, "trigger.event", "targeting.around", "targeting.area.value", "resolution.check.against.value"), ["damaged", true, 5, 28]);
    assert.equal(vomit.resolution.outcomes.failure.followUps[0].afflictionHandoff.name.toLowerCase(), "amnesia venom");
    assert.deepEqual(vomit.resolution.outcomes.success.followUps ?? [], []);
    const charge = c("Counter-Charge | Rhino Warriors");
    assert.deepEqual(pick(charge, "trigger.event", "trigger.onSelf", "trigger.within", "resolution.outcomes.success.damage.formulas.0.formula"), ["foe-mishap", true, "reach", "(2d6+5)[bludgeoning]"]);
    assert.deepEqual(charge.resolution.outcomes.success.effects.map((effect) => [effect.slug, effect.recipient ?? "target"]), [["prone", "target"], ["off-guard", "self"]]);
    const glyphs = c("Nauseating Glyphs | Lord Pandelay");
    assert.deepEqual(pick(glyphs, "builtin", "value", "when", "strikeOnly", "afterUse.recipient", "afterUse.resolution.check.against.value"), ["ac-reaction", 2, "hit", true, { count: 1, within: 5 }, 21]);
    assert.deepEqual([glyphs.afterUse.resolution.outcomes.failure.effects[0].value, glyphs.afterUse.resolution.outcomes.criticalFailure.effects[0].value], [1, 2]);
    const memory = c("Trigger Memory | The Guest");
    assert.deepEqual(pick(memory, "trigger.immunity.against", "trigger.immunity.duration", "recipient", "gateRequires", "resolution.check.traits"), ["all", { value: -1, unit: "unlimited" }, { count: 1 }, true, ["emotion", "fear", "mental", "occult"]]);
    assert.deepEqual([memory.resolution.outcomes.failure.effects[0].value, memory.resolution.outcomes.criticalFailure.effects[0].value], [1, 2]);
    // (Voltaic Surge ×2 kept as they were: its own critical fist hit, the damage whatever the save.)
    for (const [key, formula, dc] of [["Voltaic Surge | Technic Zombie (3-4)", "1d8[electricity]", 15], ["Voltaic Surge | Technic Zombie (5-6)", "2d6[electricity]", 18]]) {
        const surge = c(key);
        assert.deepEqual(pick(surge, "trigger.event", "trigger.on", "trigger.strike", "resolution.sharedDamage.components.0.formula", "resolution.check.against.value", "resolution.outcomes.success.damage.multiplier"), ["own-strike", ["criticalSuccess"], "fist", formula, dc, 1], key);
    }
    // (A for-good immunity: PF2e's unlimited duration.)
    const forGood = auras.immunityEffect(ID, memory.trigger.immunity, { ability: { name: "Trigger Memory", slug: "trigger-memory" }, source: { actorUuid: "A", name: "Guest" }, time: { worldTime: 0 } });
    assert.deepEqual(forGood.system.duration, { value: -1, unit: "unlimited", expiry: null, sustained: false });
});

test("what comes before the Strike, what a hit brings, and the 24-hour immunity whatever the result", async () => {
    users[0].isSelf = true;
    asked.answer = true;
    useCore();
    try {
        // Sudden Throw: its Perception card at the one creature, before the Strike; two creatures refused, nothing posted.
        fresh();
        let c = creature("Sudden Throw | Carman Rajani");
        let [a, b] = foes("A", "B");
        await live.playAbility(c.item, c.plan, c.t, [a, b]);
        assert.equal(cards().length, 0);
        assert.match(warns.join(" "), /exactly one/);
        fresh();
        await live.playAbility(c.item, c.plan, c.t, [a]);
        assert.deepEqual(cards().map((card) => [card.check.statistic, card.targets.map((target) => target.name)]), [["perception", ["A"]]]);
        // Gut Shot: off-guard at the adjacent creature and its own 1d4; a creature farther off refused.
        fresh();
        c = creature("Gut Shot | Powderkeg Punk Gunner");
        const far = tokenOf("Far", 2400);
        far.disposition = 1;
        scene.tokens.push(far);
        await live.playAbility(c.item, c.plan, c.t, [far]);
        assert.equal(cards().length, 0);
        assert.match(warns.join(" "), /within 5 feet/);
        fresh();
        [a] = foes("Beside");
        await live.playAbility(c.item, c.plan, c.t, [a]);
        assert.deepEqual(cards().map((card) => card.targets.map((target) => target.name)), [["Beside"], [c.t.name]]);
        // Gruesome Strike: a miss still makes it immune; then nothing more on it; another creature's hit, the extra 3 spirit and the save.
        fresh();
        c = creature("Gruesome Strike | Hellknight Paralictor");
        [a, b] = foes("Victim", "Other");
        await live.playAbility(c.item, c.plan, c.t, [a]);
        fresh();
        await attack(c.t, a, c.weapon("Mace"), "failure");
        assert.equal(cards().length, 0);
        assert.deepEqual(a.actor.itemTypes.effect.map((effect) => [effect.system.duration.value, effect.system.duration.unit]), [[24, "hours"]]);
        fresh();
        await live.playAbility(c.item, c.plan, c.t, [a]);
        fresh();
        await attack(c.t, a, c.weapon("Mace"), "success");
        assert.equal(cards().length, 0);
        assert.match(gmLines(), /is immune to it/);
        assert.equal(a.actor.itemTypes.effect.length, 1);
        fresh();
        await live.playAbility(c.item, c.plan, c.t, [b]);
        fresh();
        await attack(c.t, b, c.weapon("Mace"), "success");
        assert.deepEqual(cards().map((card) => card.plan.resolution.outcomes.success.damage?.formulas?.[0]?.formula ?? card.check.statistic), ["3[spirit]", "fortitude"]);
        // My Fight!: a hit's DC 7 flat check, a critical hit's DC 12 alone, a miss nothing.
        for (const [outcome, expected] of [["success", [7]], ["criticalSuccess", [12]], ["failure", []]]) {
            fresh();
            c = creature("My Fight! | Exthenios");
            [a] = foes(`Meddler-${outcome}`);
            await live.playAbility(c.item, c.plan, c.t, [a]);
            fresh();
            await attack(c.t, a, c.weapon("Aerekostes"), outcome);
            assert.deepEqual(cards().map((card) => card.check.dc), expected, outcome);
        }
        // Felling Ambush: a hit's Reflex save against Prone.
        fresh();
        c = creature("Felling Ambush | Ambush Copse");
        [a] = foes("Mover");
        await live.playAbility(c.item, c.plan, c.t, [a]);
        fresh();
        await attack(c.t, a, c.weapon("Log"), "success");
        assert.deepEqual(cards().map((card) => [card.check.statistic, card.check.dc]), [["reflex", 30]]);
        // Retributive Glare: a critical hit's persistent fire; a plain hit nothing.
        for (const [outcome, count] of [["success", 0], ["criticalSuccess", 1]]) {
            fresh();
            c = creature("Retributive Glare | Fiendish Viro Ahala");
            [a] = foes(`Hurter-${outcome}`);
            await live.playAbility(c.item, c.plan, c.t, [a]);
            fresh();
            await attack(c.t, a, c.weapon("Flaming Gaze", true), outcome);
            assert.equal(cards().length, count, outcome);
        }
    } finally { users[0].isSelf = undefined; game.modules.get = () => null; asked.answer = false; }
});

test("Astra's C4 review: bound to the creature it's used against, the right Strike, and a before-Strike use cut short", async () => {
    users[0].isSelf = true;
    asked.answer = true;
    useCore();
    const realCreate = ChatMessage.create;
    try {
        // Gruesome Strike used at A: a hit or miss on B brings nothing, B not made immune; a veto of the immunity, the GM told, the hit's cards kept.
        for (const outcome of ["success", "failure"]) {
            fresh();
            const c = creature("Gruesome Strike | Hellknight Paralictor");
            const [a, b] = foes("A", "B");
            await live.playAbility(c.item, c.plan, c.t, [a]);
            fresh();
            await attack(c.t, b, c.weapon("Mace"), outcome);
            assert.deepEqual([cards().length, a.actor.itemTypes.effect.length, b.actor.itemTypes.effect.length], [0, 0, 0], outcome);
            assert.match(gmLines(), /wasn't at the creature it was used against/);
        }
        fresh();
        let c = creature("Gruesome Strike | Hellknight Paralictor");
        let [a] = foes("A");
        await live.playAbility(c.item, c.plan, c.t, [a]);
        a.actor.createEmbeddedDocuments = async () => [];
        fresh();
        await attack(c.t, a, c.weapon("Mace"), "success");
        assert.equal(cards().length, 2);
        assert.match(gmLines(), /by hand — the effect wasn't saved/);
        // Gut Shot: once per round; a card that doesn't post stops it, and the retry posts only the missing part.
        for (const veto of [0, 1, 2]) {
            fresh();
            c = creature("Gut Shot | Powderkeg Punk Gunner");
            [a] = foes("A");
            game.combat = { started: true, id: `C${veto}`, round: 1, turn: 0, combatants: [{ token: c.t }] };
            game.combats = [game.combat];
            let index = 0;
            ChatMessage.create = async (data) => (data.flags?.[ID]?.card && ++index === veto ? null : realCreate(data));
            for (let use = 0; use < 2; use++) await live.playAbility(c.item, c.plan, c.t, [a]);
            assert.deepEqual(cards().map((card) => card.targets[0].name), ["A", c.t.name], `veto ${veto}`);
            if (veto) assert.match(gmLines(), /didn't post, and its Strike isn't armed\. By hand: /);
            else assert.match(warns.join(" "), /already used this round/);
            ChatMessage.create = realCreate;
        }
        game.combat = null;
        game.combats = null;
        // Sudden Throw with a bow, My Fight!'s void bolt at a creature in reach: nothing.
        fresh();
        c = creature("Sudden Throw | Carman Rajani");
        [a] = foes("A");
        await live.playAbility(c.item, c.plan, c.t, [a]);
        fresh();
        await attack(c.t, a, c.weapon("Longbow", true), "success");
        assert.equal(gmLines(), "");
        fresh();
        c = creature("My Fight! | Exthenios");
        [a] = foes("A");
        await live.playAbility(c.item, c.plan, c.t, [a]);
        fresh();
        await attack(c.t, a, c.weapon("Void Bolt", true), "success");
        assert.equal(cards().length, 0);
        assert.match(gmLines(), /within its reach — a melee Strike/);
        // Felling Ambush: the mover farther than 10 feet refused at use.
        fresh();
        c = creature("Felling Ambush | Ambush Copse");
        [a] = foes("Far");
        a.x = 1200;
        await live.playAbility(c.item, c.plan, c.t, [a]);
        assert.match(warns.join(" "), /within 10 feet/);
    } finally { ChatMessage.create = realCreate; users[0].isSelf = undefined; game.modules.get = () => null; asked.answer = false; game.combat = null; game.combats = null; }
});

test("Astra's C4 recheck: a part that posted and then threw isn't posted again; a swapped actor; My Fight!'s melee beyond reach; off-guard to that Strike alone", async () => {
    users[0].isSelf = true;
    asked.answer = true;
    useCore();
    const realCreate = ChatMessage.create;
    try {
        for (const late of [1, 2]) {
            fresh();
            game.messages.clear();
            const c = creature("Gut Shot | Powderkeg Punk Gunner");
            const [a] = foes("A");
            game.combat = { started: true, id: `L${late}`, round: 1, turn: 0, combatants: [{ token: c.t }] };
            game.combats = [game.combat];
            let index = 0;
            // (Its message stored, as Foundry's is, before the throw.)
            ChatMessage.create = async (data) => { const made = await realCreate(data); game.messages.set(made.id, message(made)); if (data.flags?.[ID]?.card && ++index === late) throw new Error("late"); return made; };
            for (let use = 0; use < 2; use++) await live.playAbility(c.item, c.plan, c.t, [a]);
            assert.deepEqual(cards().map((card) => card.targets[0].name), ["A", c.t.name], `late ${late}`);
            ChatMessage.create = realCreate;
        }
        game.messages.clear();
        game.combat = null;
        game.combats = null;
        // Gruesome Strike at A, A's token then another actor's: nothing for it.
        fresh();
        let c = creature("Gruesome Strike | Hellknight Paralictor");
        let [a, b] = foes("A", "B");
        await live.playAbility(c.item, c.plan, c.t, [a]);
        a.actor = b.actor;
        fresh();
        await attack(c.t, a, c.weapon("Mace"), "success");
        assert.deepEqual([cards().length, b.actor.itemTypes.effect.length], [0, 0]);
        // My Fight!: its melee Strike at a creature beyond its reach — nothing.
        fresh();
        c = creature("My Fight! | Exthenios");
        [a] = foes("Far");
        a.x = 1200;
        await live.playAbility(c.item, c.plan, c.t, [a]);
        fresh();
        await attack(c.t, a, c.weapon("Aerekostes"), "success");
        assert.equal(cards().length, 0);
        assert.match(gmLines(), /beyond its reach — its void bolt Strike/);
        // Off-guard to that Strike alone: Gut Shot's named pistol, Sudden Throw's thrown ranged Strike.
        assert.deepEqual(creature("Gut Shot | Powderkeg Punk Gunner").plan.atUse[0].offGuardFor, { strike: "flintlock pistol" });
        assert.deepEqual(creature("Sudden Throw | Carman Rajani").plan.atUse[0].offGuardFor, { thrown: true });
    } finally { ChatMessage.create = realCreate; users[0].isSelf = undefined; game.modules.get = () => null; asked.answer = false; game.combat = null; game.combats = null; game.messages.clear(); }
});
