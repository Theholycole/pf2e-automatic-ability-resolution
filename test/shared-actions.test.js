import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const ID = "pf2e-automatic-ability-resolution";
const FIX = JSON.parse(fs.readFileSync(new URL("./fixtures/shared.json", import.meta.url)));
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
import { compileAbility } from "../src/compiler/index.js";
const cards = () => posted.filter((data) => data.flags?.[ID]?.card).map((data) => data.flags[ID].card);
const fresh = () => { posted.length = 0; warns.length = 0; asked.length = 0; };
let round = 0;
const attack = (src, target, weapon, outcome, total = 30, natural = 10) => live.cardsForRiders({ token: src, actor: src.actor, rolls: [{ total, dice: [{ total: natural }] }], flags: { pf2e: { origin: { uuid: weapon.uuid }, context: { type: "attack-roll", target: { token: target?.uuid ?? null }, outcome, options: [] } } } });
function setup(id) {
    fresh();
    asked.answer = true;
    const f = FIX[id];
    const src = tokenOf("source" + ++round, 0);
    const foe = tokenOf("foe" + round);
    foe.actor.size = "med";
    foe.actor.getStatistic = () => ({ dc: { value: 25 } });
    const actor = src.actor;
    actor.alliance = "opposition"; foe.actor.alliance = "party";
    actor.items = structuredClone(f.others);
    actor.rollOptions = { all: {}, damage: {}, "strike-damage": {} };
    actor.toggleRollOption = async (d, key, _, value) => { actor.rollOptions[d][key] = value; };
    const item = { ...structuredClone(f.item), documentName: "Item", actor, uuid: "Item."+round, id: String(round), flags: {},
        async setFlag(scope,key,value) { (this.flags[scope] ??= {})[key] = value; },
        async unsetFlag(scope,key) { delete this.flags[scope][key]; } };
    items.set(item.uuid, item);
    const plan = compileAbility(item, { actor, pack: f.pack, basicActions });
    scene.tokens = [src, foe];
    const use = () => live.playAbility(item, plan, src, [foe]);
    const weapon = (name, isRanged = false, traits = []) => {
        const w = { name, isRanged, type: "melee", actor, uuid: item.uuid+"."+name, system: {traits:{value:traits}} };
        items.set(w.uuid,w);
        return w;
    };
    const hit = (w, outcome = "success") => attack(src, foe, w, outcome);
    return { plan, item, src, foe, use, hit, weapon };
}

const damage = (w, t, lost = 1, actor = t.actor.uuid) => live.seriesAfterDamage({token:t,flags:{pf2e:{
    context:{type:"damage-taken"}, origin:{uuid:w.uuid}, appliedDamage:{uuid:actor,updates:[{path:"system.attributes.hp.temp",value:lost}]}
}}});
import { compileBasicActions } from "../src/compiler/index.js";
import { readDocuments } from "../tools/leveldb.mjs";
import { manageShared, fascinationEnded } from "../scripts/shared-actions.js";
import { recordRoll } from "../src/live/card.js";
const basicActions = compileBasicActions(readDocuments(process.env.HOME + "/.local/share/FoundryVTT/Data/systems/pf2e/packs/actions").filter(d => d.collection === "items"));
let seq = 0;
foundry.utils = { randomID: () => String(++seq) };
function documents(actor) {
    const list = actor.itemTypes.effect;
    const flags = {};
    actor.getFlag = (_,key) => flags[key];
    actor.setFlag = async (_,key,value) => flags[key] = value;
    actor.createEmbeddedDocuments = async (_, [data]) => {
        const id = String(++seq);
        const e = {...structuredClone(data),actor,id,uuid:actor.uuid+".Item."+id};
        e.update = async changes => {
            for (const [path,value] of Object.entries(changes)) {
                const parts = path.split(".");
                const name = parts.pop();
                parts.reduce((o,k) => o[k],e)[name] = value;
            }
        };
        e.delete = async () => { list.splice(list.indexOf(e),1); items.delete(e.uuid); };
        list.push(e);
        items.set(e.uuid,e);
        return [e];
    };
    return list;
}
const apply = (card,i=0) => live.applyChange({op:"effect",effect:{kind:"note"},target:card.targets[i].id},card);
const control = () => posted.at(-1).flags[ID].sharedControl;
const additional = (name,x=200) => {
    const other = tokenOf(name,x);
    other.actor.alliance = "party";
    other.actor.getStatistic = () => ({dc:{value:31}});
    scene.tokens.push(other);
    return other;
};

test("Quake uses damaging bludgeoning evidence, foes in the area and one fixed terrain region",async () => {
    const {use,hit,weapon,foe} = setup(172);
    const second = additional("second");
    additional("far",400);
    additional("friend").actor.alliance = "opposition";
    const made = [];
    scene.createEmbeddedDocuments = async (_,data) => {made.push(...data);return data;};
    const w = weapon("Kanabo");
    w.system.damageRolls = {a:{damageType:"piercing"}};
    await hit(w); await damage(w,foe); await use();
    w.system.damageRolls.a.damageType = "bludgeoning";
    await hit(w); await damage(w,foe,0); await use();
    assert.equal(made.length,0);
    await hit(w); await damage(w,foe); await use();
    assert.equal(made.length,1);
    assert.equal(made[0].attachment,undefined);
    assert.equal(made[0].behaviors[0].system.difficulties.walk,2);
    const c = cards()[0];
    assert.deepEqual(c.targets.map(t=>t.name),[foe.name,second.name]);
    assert.equal(c.check.once,true);
    const rows = c.plan.resolution.outcomes;
    assert.equal(rows.failure.forcedMovement.distance,10);
    assert.equal(rows.success.effects[0].slug,"prone");
    assert.equal(rows.criticalSuccess.damage.formulas[0].formula,"6d6[bludgeoning]");
    await use();
    assert.equal(made.length,1);
});

test("Unsinkable variants use the deck gate and one Athletics roll against different Fortitude DCs", async () => {
    for (const id of [377,382]) {
        const {item,plan,src,foe,use} = setup(id);
        asked.answer=false;
        await use();
        assert.equal(cards().length,0);
        asked.answer=true;
        await live.playAbility(item,plan,src,[foe,additional("other")]);
        const c = cards()[0];
        assert.equal(c.check.against,"fortitude");
        assert.deepEqual(c.plan.resolution.outcomes,basicActions.trip.resolution.outcomes);
        const rolled = recordRoll(c,c.targets[0].id,{degree:"success",total:27,natural:10});
        assert.deepEqual(rolled.targets.map(t=>t.degree),["success","failure"]);
    }
});

test("Causerie limits, choice, group Sustain, early end and delayed immunity", async () => {
    const {src,foe,item,plan} = setup(206);
    const other = additional("listener");
    const group = [foe,other,additional("c"),additional("d"),additional("e")];
    foundry.applications.api.DialogV2.prompt = async () => "society";
    await live.playAbility(item,plan,src,group);
    foe.x = 1300;
    await live.playAbility(item,plan,src,[foe]);
    assert.equal(cards().length,0);
    foe.x=100;
    await live.playAbility(item,plan,src,[foe,other]);
    const c = cards()[0];
    assert.equal(c.check.statistic,"society");
    assert.equal(c.check.once,true);
    const a = documents(foe.actor), b = documents(other.actor);
    await apply(c); await apply(c,1);
    const flag = control();
    assert.equal(a.length,1);
    assert.equal(a[0].system.rules[0].uuid,plan.fascinate);
    await manageShared(flag,"sustain");
    assert.equal(a[0].system.duration.value,2);
    assert.equal(b[0].system.duration.value,2);
    const ended = a[0];
    await ended.delete();
    await fascinationEnded(ended,true);
    assert.equal(a[0].flags[ID].immunity.slug,"courteous-causerie");
    assert.equal(a[0].system.duration.unit,"hours");
    for(let i=0;i<11;i++) await manageShared(flag,"sustain");
    assert.equal(b[0].system.duration.value,10);
    b[0].isExpired = true;
    await fascinationEnded(b[0]);
    await fascinationEnded(b[0]);
    assert.equal(b.length,2);
});

test("Alignment replaces on success, not on an attempt. Realign uses the enemy's Will, no new astrology roll",async () => {
    const {src,foe,item,plan,use} = setup(502);
    const ally = additional("friend");
    ally.actor.alliance="opposition";
    const a = documents(ally.actor), b = documents(foe.actor);
    documents(src.actor);
    await live.playAbility(item,plan,src,[ally]);
    const c = cards()[0];
    assert.equal(c.check.statistic,"astrology-lore");
    assert.equal(c.plan.trigger.immunity.duration.unit,"days");
    await apply(c);
    assert.equal(a[0].system.rules[0].value,2);
    await use();
    assert.equal(a.length,1);
    await apply(cards()[1]);
    assert.equal(a.length,0);
    assert.equal(b[0].system.rules[0].affects,"origin");
    const flag = control();
    let degree=1;
    foe.actor.getStatistic = slug => ({roll:async opts=>{
        assert.equal(slug,"will");assert.equal(opts.dc.value,22);return {options:{degreeOfSuccess:degree++}};
    }});
    await manageShared(flag,"realign");
    assert.equal(b.length,1);
    await manageShared(flag,"realign");
    assert.equal(b.length,0);
});

import { resolveSave } from "../../pf2e-resolution-core/src/index.js";
async function applyCard(card,degree) {
    game.user.isSelf = true;
    game.modules.get = id => id === "pf2e-resolution-core" ? {api:{registry:{resolve:resolveSave}}} : null;
    const message = {id:"msg"+ ++seq, flags:{[ID]:{card}},
        getFlag(scope,key){return this.flags[scope]?.[key];},
        async update(values){this.flags[ID].card = values["flags."+ID+".card"];return this;}};
    game.messages.set(message.id,message);
    Object.assign(card.targets[0],{degree,total:20,natural:10});
    await live.asGM(message,"apply",null,{});
    return live.stateOf(message);
}

test("Core Apply grants one day on all four Align results, and no immediate Causerie immunity", async () => {
    for (const degree of ["failure","criticalFailure","success","criticalSuccess"]) {
        const {src,foe,use} = setup(502);
        documents(src.actor);
        const list = documents(foe.actor);
        await use();
        const result = await applyCard(cards()[0],degree);
        assert.equal(result.status,"applied");
        assert.equal(list.filter(e=>e.flags[ID]?.immunity).length,1);
        assert.equal(list.length,degree.toLowerCase().includes("failure") ? 1 : 2);
    }
    const {foe,use} = setup(206);
    foundry.applications.api.DialogV2.prompt = async () => "performance";
    const list = documents(foe.actor);
    await use();
    await applyCard(cards()[0],"success");
    assert.equal(list.length,1);
    assert.equal(list[0].flags[ID].shared.kind,"talk");
});
