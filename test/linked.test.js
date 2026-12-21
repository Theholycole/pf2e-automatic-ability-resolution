import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const ID = "pf2e-automatic-ability-resolution";
const FIX = JSON.parse(fs.readFileSync(new URL("./fixtures/linked.json", import.meta.url)));
const posted = [];
const warns = [];
const users = [{ id: "gm", isGM: true, isSelf:true }];
const scene = { uuid: "Scene.t", id: "t", grid: { size: 100, distance: 5 }, tokens: [] };
const tokenOf = (name, x = 100, ac = 25) => {
    const actor = { uuid: `Actor.${name}`, name, type: "npc", traits: new Set(), system: { attributes: { hp: { value: 30, max: 30 }, ac: { value: ac } } }, itemTypes: { action: [], condition: [], effect: [] }, conditions: { active: [] }, isOfType: (kind) => kind === "creature" };
    return { id: name, uuid: `Scene.t.Token.${name}`, name, x, y: 0, width: 1, height: 1, elevation: 0, disposition: -1, parent: scene, actor, document: null };
};
const items = new Map();
const hooks = {};
Object.assign(globalThis, {
    Hooks: { on: (name, fn) => (hooks[name] ??= []).push(fn), off: (name,id) => hooks[name].splice(id-1,1), callAll() {}, once() {} },
    ui: { notifications: { error() {}, warn: (text) => warns.push(text) } },
    game: { user: users[0], users: Object.assign(users, { activeGM: users[0] }), modules: { get: () => null }, messages: new Map(), time: { worldTime: 0 }, combat: null, combats: null },
    document: { getElementById: () => true, querySelectorAll: () => [] },
    canvas: { scene },
    Roll: class { constructor(formula) { this.formula = formula; } async evaluate() { return { total: 13, formula: this.formula, toMessage: async () => null }; } },
    ChatMessage: { getWhisperRecipients: () => users, getSpeaker: () => ({ alias: "GM" }), create: async (data) => { posted.push(data); return { id: `m${posted.length}`, ...data }; } },
    fromUuidSync: () => null,
    fromUuid: async (uuid) => items.get(uuid) ?? [...scene.tokens, ...scene.tokens.map((token) => token.actor)].find((each) => each.uuid === uuid) ?? null
});
globalThis.foundry = { applications: { api: { DialogV2: { confirm: async () => false } } } };
const live = await import("../scripts/live.js");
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
const foes = (...names) => { const list = names.map((name, index) => { const token = tokenOf(name, 100 * (index + 1)); token.disposition = 1; effectsOn(token.actor); return token; }); scene.tokens.push(...list); return list; };
const attack = (src, target, weapon, outcome, total = 30, natural = 10) => live.cardsForRiders({ token: src, actor: src.actor, rolls: [{ total, dice: [{ total: natural }] }], flags: { pf2e: { origin: { uuid: weapon.uuid }, context: { type: "attack-roll", target: { token: target?.uuid ?? null }, outcome, options: [] } } } });
const { endQi } = await import("../scripts/linked.js");
let sequence = 0;
foundry.utils = { randomID: () => "u" + ++sequence };
globalThis.CONFIG = { Dice: { rolls: [class DamageRoll {
    constructor(formula) { this.formula = formula; }
    async evaluate() { return this; }
}] } };
game.modules.get = id => id === "pf2e-resolution-core" ? { api: { registry: { resolve: resolveSave } } } : null;
function setup(id) {
    fresh();
    const t = tokenOf("Source" + ++round, 0);
    scene.tokens = [t];
    effectsOn(t.actor);
    const flags = {};
    t.actor.getFlag = (_, key) => flags[key];
    t.actor.setFlag = async (_, key, value) => flags[key] = value;
    const item = { ...FIX[id], actor: t.actor, uuid: "Item.test" + round, documentName: "Item" };
    items.set(item.uuid, item);
    const plan = compileAbility(item);
    const [a,b] = foes("A","B");
    for (const token of scene.tokens) {
        const actor = token.actor;
        actor.signature = token.id;
        actor.armorClass = { value: 27 };
        actor.hits = [];
        actor.applyDamage = async ({damage,rollOptions}) => {
            actor.hits.push(damage.formula);
            if (damage.formula.includes("persistent")) actor.itemTypes.condition.push({ id:"void", slug:"persistent-damage", system:{persistent:{damageType:"void"}} });
            const loss = Math.max(0, parseInt(damage.formula) - (actor.resist ?? 0)) || 0;
            actor.system.attributes.hp.value -= loss;
            const appliedDamage = { uuid:actor.uuid, persistent:["void"], updates:[{path:"system.attributes.hp.value",value:loss}] };
            for (const fn of hooks.preCreateChatMessage ?? []) fn({ flags:{pf2e:{context:{type:"damage-taken",options:[...rollOptions]}, appliedDamage}}, updateSource: data => actor.audience = data.whisper });
        };
    }
    const weapon = { actor:t.actor, type:"melee", uuid:"Item.weapon", name:"Fist", system:{ traits:{ value:["unarmed"] } } };
    items.set(weapon.uuid, weapon);
    const use = (...targets) => live.playAbility(item, plan, t, targets);
    foundry.applications.api.DialogV2.confirm = async () => true;
    return { item, plan, t, a, b, weapon, use };
}
function latest(degree) {
    const data = posted.filter(d => d.flags?.[ID]?.card).at(-1);
    const card = message({ ...data, id: "p" + ++sequence });
    game.messages.set(card.id, card);
    if (degree) Object.assign(card.flags[ID].card.targets[0], { degree, total:20, natural:10 });
    return card;
}
const apply = card => live.asGM(card, "apply", null, {});

test("Mimic Shadow uses only the failed target's signature, and its Strike invokes a separate fear save", async () => {
    for (const id of [322,410,411,420]) {
        const {t,a,b,use,weapon} = setup(id);
        await use(a);
        assert.equal(cards()[0].check.dc, 21);
        await apply(latest("failure"));
        const [mark] = t.actor.itemTypes.effect;
        assert.equal(mark.system.duration.unit, "hours");
        assert.deepEqual(mark.system.rules.map(r => [r.selector,r.value,r.predicate]), [["attack",2,["target:signature:A"]],["strike-damage",2,["target:signature:A"]]]);
        await attack(t,b,weapon,"success");
        await attack(t,a,weapon,"failure");
        assert.equal(cards().length,1);
        await attack(t,a,weapon,"criticalSuccess");
        assert.equal(cards().length,2);
        const fear = latest("failure");
        assert.equal(fear.flags[ID].card.plan.lockTargets,true);
        const cond = { id:"f", slug:"frightened", value:2, active:true };
        a.actor.itemTypes.condition.push(cond);
        game.pf2e = { ConditionManager: { updateConditionValue: async (_,actor,n) => cond.value = n } };
        await apply(fear);
        assert.equal(cond.value,3);
        mark.isExpired = true;
        await attack(t,a,weapon,"success");
        assert.equal(cards().length,2);
        await use(b);
        assert.equal(t.actor.itemTypes.effect.length,0);
        await apply(latest("success"));
        assert.equal(t.actor.itemTypes.effect.length,0);
    }
});

test("An earlier Mimic save cannot replace the new quarry, a declined use costs nothing", async () => {
    const {t,a,b,use} = setup(322);
    await use(a);
    const old = latest("failure");
    await use(b);
    await apply(old);
    assert.equal(t.actor.itemTypes.effect.length,0);
    await apply(latest("criticalFailure"));
    foundry.applications.api.DialogV2.confirm = async () => false;
    await use(a);
    assert.equal(cards().length,2);
    assert.equal(t.actor.itemTypes.effect[0].flags[ID].shadow.actor,b.actor.uuid);
});

test("Disrupt Qi requires an unarmed hit on the living and cleans up only its own grant", async () => {
    const {t,a,use,weapon} = setup(231);
    await use();
    weapon.system.traits.value = [];
    await attack(t,a,weapon,"success");
    assert.equal(cards().length,0);
    weapon.system.traits.value = ["unarmed"];
    a.actor.modeOfBeing = "undead";
    await attack(t,a,weapon,"success");
    assert.equal(cards().length,0);
    a.actor.modeOfBeing = "living";
    await use();
    await attack(t,a,weapon,"success");
    assert.equal(cards().length,1);
    const existing = { id:"existing", slug:"enfeebled", value:3 };
    a.actor.itemTypes.condition.push(existing);
    await apply(latest());
    assert.match(a.actor.hits[0],/3d6.*persistent,void/);
    const [effect] = a.actor.itemTypes.effect;
    assert.equal(effect.system.rules[0].alterations[0].value,2);
    await endQi({id:"other",slug:"persistent-damage"},a.actor);
    assert.equal(a.actor.itemTypes.effect.length,1);
    await endQi(a.actor.itemTypes.condition.pop(),a.actor);
    assert.equal(a.actor.itemTypes.effect.length,0);
    assert.deepEqual(a.actor.itemTypes.condition,[existing]);
});

test("Body Strike refuses a lost grab, and halves post-resistance loss without a second die roll", async () => {
    const {a,b,use} = setup(546);
    await use(a,b);
    assert.equal(cards().length,0);
    a.actor.itemTypes.condition.push({id:"grab",slug:"grabbed",active:true});
    b.actor.resist = 4;
    await use(a,b);
    const stale = latest("success");
    a.actor.itemTypes.condition[0].id = "other";
    await assert.rejects(apply(stale),/hold/);
    assert.deepEqual(b.actor.hits,[]);
    await use(b,a);
    const card = latest("success");
    assert.equal(card.flags[ID].card.check.modifier,30);
    assert.equal(card.flags[ID].card.targets[0].dc,27);
    await apply(card);
    await apply(card);
    assert.deepEqual(b.actor.hits,["13[bludgeoning]"]);
    assert.deepEqual(a.actor.hits,["4[bludgeoning]"]);
});

test("Lasting Illusion only checks after the trigger, costs mental damage on either result", async () => {
    const {t,a,use} = setup(500);
    foundry.applications.api.DialogV2.confirm = async () => false;
    await use(a);
    assert.equal(cards().length,0);
    foundry.applications.api.DialogV2.confirm = async () => true;
    for (const degree of ["success","failure"]) {
        await use(a);
        assert.equal(cards().at(-1).check.dc,5);
        assert.equal(cards().at(-1).check.statistic,"flat");
        await apply(latest(degree));
    }
    assert.deepEqual(t.actor.hits,["13[mental]","13[mental]"]);
    assert.deepEqual(a.actor.hits,[]);
});

test("Body Strike has one typed instance, respects reach and resistance, and keeps the captive private", async () => {
    const {a,b,use,plan} = setup(546);
    const { parseDamage } = await import("../../pf2e-resolution-core/src/index.js");
    for (const [degree, factor] of [["success",1],["criticalSuccess",2]]) {
        const parts = parseDamage(plan.resolution.outcomes[degree].damage.formulas[0].formula);
        assert.equal(parts.length,1);
        assert.deepEqual([parts[0].type,parts[0].constant,parts[0].dice[0].factor],["bludgeoning",16 * factor,factor]);
    }
    a.actor.itemTypes.condition.push({id:"grab",slug:"grabbed",active:true});
    a.hidden = true;
    b.x = 400;
    await use(a,b);
    assert.equal(cards().length,0);
    b.x = 200;
    b.actor.resist = 99;
    await use(a,b);
    assert.equal(cards().at(-1).gmOnly,true);
    await apply(latest("success"));
    assert.deepEqual(a.actor.hits,[]);
    b.actor.resist = 0;
    await use(a,b);
    await apply(latest("failure"));
    assert.deepEqual(a.actor.hits,[]);
    await use(a,b);
    await apply(latest("success"));
    assert.deepEqual(a.actor.audience,["gm"]);
    assert.deepEqual(a.actor.hits,["6[bludgeoning]"]);
    assert.equal(hooks.preCreateChatMessage.length,0);
});

test("Presets do not arm duplicate Qi or unrestricted shadow bonuses", async () => {
    for (const [id,domain,key] of [[231,"damage","disrupt-qi"],[322,"all","mimic-shadow"]]) {
        const {t,a,use,weapon} = setup(id);
        t.actor.rollOptions = { [domain]: { [key]: true } };
        await use(a);
        await attack(t,a,weapon,"success");
        assert.equal(cards().length,0);
        assert.equal(t.actor.rollOptions[domain][key],true);
        assert.match(warns.at(-1),/switch/);
    }
});
