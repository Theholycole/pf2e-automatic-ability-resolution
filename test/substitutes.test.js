import test from "node:test";
import assert from "node:assert/strict";
const { compileAbility, compileBasicActions } = await import("../src/compiler/index.js");
const BASIC = compileBasicActions((await (await import("../tools/leveldb.mjs")).readDocuments(`${process.env.HOME}/.local/share/FoundryVTT/Data/systems/pf2e/packs/actions`)).filter((doc) => doc.collection === "items"));
import fs from "node:fs";

const ID = "pf2e-automatic-ability-resolution";
const FIX = JSON.parse(fs.readFileSync(new URL("./fixtures/substitutes.json", import.meta.url)));
const posted = [];
const warns = [];
const users = [{ id: "gm", isGM: true, isSelf: true }];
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
const cards = () => posted.filter((data) => data.flags?.[ID]?.card).map((data) => data.flags[ID].card);
const fresh = () => { posted.length = 0; warns.length = 0; asked.length = 0; };
let round = 0;
const attack = (src, target, weapon, outcome, total = 30, natural = 10) => live.cardsForRiders({ token: src, actor: src.actor, rolls: [{ total, dice: [{ total: natural }] }], flags: { pf2e: { origin: { uuid: weapon.uuid }, context: { type: "attack-roll", target: { token: target?.uuid ?? null }, outcome, options: [] } } } });
const gmLines = () => posted.filter((data) => !data.flags?.[ID]?.card).map((data) => data.content ?? "").join(" ");
function setup(id) {
    fresh();
    asked.answer = true;
    const f = FIX[id];
    const src = tokenOf("source" + ++round, 0);
    const foe = tokenOf("foe" + round);
    foe.actor.size = "med";
    foe.actor.getStatistic = () => ({ dc: { value: 25 } });
    const actor = src.actor;
    actor.items = structuredClone(f.others);
    actor.rollOptions = { all: {}, damage: {}, "strike-damage": {} };
    actor.toggleRollOption = async (d, key, _, value) => { actor.rollOptions[d][key] = value; };
    const item = { ...structuredClone(f.item), documentName: "Item", actor, uuid: "Item."+round, id: String(round), flags: {},
        async setFlag(scope,key,value) { (this.flags[scope] ??= {})[key] = value; },
        async unsetFlag(scope,key) { delete this.flags[scope][key]; } };
    items.set(item.uuid, item);
    const plan = compileAbility(item, { actor, pack: f.pack, basicActions: BASIC });
    scene.tokens = [src, foe]; game.combats = []; game.combat = null;
    src.actor.level = f.level; foe.actor.level = 1; foe.disposition = 1;
    const use = () => live.playAbility(item, plan, src, [foe]);
    return { plan, item, src, foe, use, actor };
}
const dead = (token) => { token.actor.isDead = true; token.actor.system.attributes.hp.value = 0; };

test("Substitute, Summon and Death readings", () => {
    const plans = Object.fromEntries(Object.keys(FIX).map((id) => [id, setup(id).plan]));
    assert.deepEqual([plans[237].fieldAction, plans[237].resolution.check.modifier, plans[237].recipient.within, plans[237].attackRoll], ["scraps", 12, 20, { map: true }]);
    assert.equal(plans[237].resolution.outcomes.criticalSuccess.damage.formulas[0].formula, "(2d10+5)[bludgeoning]");
    assert.deepEqual([plans[412].hpCost, plans[412].resolution.check.modifier, plans[412].attackRoll.increment, plans[412].recipient.within], [4, 10, 20, 120]);
    assert.equal(plans[412].resolution.outcomes.criticalSuccess.damage.formulas[0].formula, "2*(1d10+11)[piercing]");
    assert.deepEqual([plans[104].builtin, plans[104].strike, plans[104].nativeToggle.option, plans[104].gateRequires], ["strike-activity", "hand", "bones-of-stone", true]);
    assert.deepEqual([plans[195].resolution.check.modifier, plans[195].attackRoll.map, plans[195].spawn.degrees], [14, false, ["criticalSuccess", "success", "failure"]]);
    assert.equal(plans[195].resolution.outcomes.failure.damage.mode, "none");
    assert.deepEqual([plans[140].spawn.name, plans[140].spawn.max, plans[140].recipient.dead], ["Zombie Lord", 4, "only"]);
    assert.deepEqual([plans[209].spawn.name, plans[209].spawn.max], ["Wight", undefined]);
    assert.deepEqual(plans[154].resolution.outcomes.criticalFailure.effects[0], { kind: "condition", slug: "dying", value: 2, duration: null, stack: { by: 2 } });
    assert.deepEqual([plans[498].fieldAction, plans[498].recipient.within, plans[498].resolution.outcomes.failure.noteEffects[0].duration.value], ["feral", 100, 7]);
    // (Bones of Stone without PF2e's own 4d6 rule: not this reading.)
    const bare = setup(104); bare.item.system.rules = [];
    assert.notEqual(compileAbility(bare.item, { actor: bare.actor, pack: FIX[104].pack, basicActions: BASIC })?.nativeToggle?.option, "bones-of-stone");
});

test("Bone Missile pays its Hit Points first; no payment, no attack", async () => {
    const t = setup(412);
    t.actor.update = async () => { throw new Error("refused"); };
    await t.use();
    assert.equal(cards().length, 0);
    assert.match(warns.join(" "), /weren't paid/);
    const u = setup(412);
    u.actor.update = async (data) => { u.actor.system.attributes.hp.value = data["system.attributes.hp.value"]; };
    await u.use();
    assert.equal(u.actor.system.attributes.hp.value, 26);
    assert.equal(cards().length, 1);
});

test("Ranges and eligibility: Tossed Scraps 20 feet, Wake the Dead only the dead, Feral Corruption only animals", async () => {
    const t = setup(237); t.foe.x = 500;
    await t.use();
    assert.equal(cards().length, 0);
    assert.match(warns.join(" "), /within 20 feet/);
    const w = setup(140); w.foe.actor.hasCondition = () => false;
    await w.use();
    assert.equal(cards().length, 0);
    assert.match(warns.join(" "), /isn't dead/);
    const v = setup(140); dead(v.foe);
    await v.use();
    assert.equal(cards().length, 1);
    const f = setup(498);
    await f.use();
    assert.equal(cards().length, 0);
    assert.match(warns.join(" "), /animal/);
});

test("Steal Soul: the dying roll; the dead give up one soul at a time", async () => {
    const t = setup(154); t.foe.actor.hasCondition = (slug) => slug === "dying";
    await t.use();
    assert.equal(cards().length, 1);
    const u = setup(154); dead(u.foe);
    const made = [];
    u.actor.itemTypes.effect = made;
    u.actor.createEmbeddedDocuments = async (_, list) => list.map((data) => { const doc = { ...data, delete: async () => made.splice(made.indexOf(doc), 1) }; made.push(doc); return doc; });
    await u.use();
    assert.equal(made.length, 1);
    assert.match(made[0].name, /Imprisoned soul/);
    asked.answer = false;
    await u.use();
    assert.equal(made.length, 1);
    assert.equal(made[0].flags[ID].stolenSoul.name, u.foe.name);
});
