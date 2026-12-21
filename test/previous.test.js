import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const ID = "pf2e-automatic-ability-resolution";
const FIX = JSON.parse(fs.readFileSync(new URL("./fixtures/previous.json", import.meta.url)));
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
    const plan = compileAbility(item, { actor, pack: f.pack });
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

import { followShadow, previousCheck } from "../scripts/previous.js";

const damage = (w, t, lost = 1, actor = t.actor.uuid) => live.seriesAfterDamage({token:t,flags:{pf2e:{
    context:{type:"damage-taken"}, origin:{uuid:w.uuid}, appliedDamage:{uuid:actor,updates:[{path:"system.attributes.hp.temp",value:lost}]}
}}});
const link = () => posted.find(m => m.flags?.[ID]?.previousCheck)?.flags[ID].previousCheck;
function holder(t) {
    const list = t.actor.itemTypes.effect;
    t.actor.createEmbeddedDocuments = async (_, [data]) => {
        const e = {...data,id:"held", delete: async () => list.splice(list.indexOf(e),1)};
        list.push(e);
        return [e];
    };
}
async function applyNote(card) {
    return live.applyChange({ op:"effect",effect:{kind:"note"},target:card.targets[0].id }, card);
}

test("Flay needs actual damage from a different melee weapon, no intervening check, same victim", async () => {
    for (const mode of ["resist","unarmed","ranged","razor","other","skill","noProof","ok"]) {
        const {src,foe,item,plan,weapon,hit} = setup(118);
        const w = weapon(mode === "razor" ? "War Razor" : "Shortsword",mode === "ranged",mode === "unarmed" ? ["unarmed"] : []);
        await hit(w);
        if (mode !== "noProof") await damage(w,foe,mode === "resist" ? 0 : 1);
        if (mode === "skill") await live.cardsForRiders({token:src,flags:{pf2e:{context:{type:"skill-check"}}}});
        const armed = await live.playAbility(item,plan,src,mode === "other" ? [src] : []);
        assert.equal(!!armed, mode === "ok",mode);
        const razor = weapon("War Razor");
        await hit(razor);
        const on = () => !!src.actor.rollOptions["strike-damage"].flay;
        assert.equal(on(),mode === "ok",mode);
        await live.toggleAfterDamage({actor:src.actor,token:src,flags:{pf2e:{context:{type:"damage-roll",target:{token:foe.uuid}},origin:{uuid:razor.uuid}}}});
        assert.equal(on(),false);
    }
});

test("Repulsing Blow always pushes, only critical hit bypasses Will", async () => {
    for (const mode of ["failure","success","criticalSuccess","wrong"]) {
        const {use,weapon,hit} = setup(247);
        await hit(weapon("Warhammer",false,mode === "wrong" ? [] : ["shove"]),mode === "wrong" ? "success" : mode);
        await use();
        if (["failure","wrong"].includes(mode)) { assert.equal(cards().length,0); continue; }
        const card = cards()[0];
        assert.equal(card.check.kind,mode === "success" ? "save" : "automatic");
        if (mode === "success") assert.equal(card.check.dc,33);
        const rows = card.plan.resolution.outcomes;
        assert.equal(!!rows.success.noteEffects?.length,mode === "criticalSuccess");
        assert.equal(rows.failure.noteEffects[0].duration.value,1);
        for (const row of Object.values(rows)) assert.equal(row.forcedMovement.distance,10);
        await use();
        assert.equal(cards().length,1);
    }
});

test("Both wisps require an adjacent tendril hit and Step, scoped attachment follows, own-turn escape", async () => {
    for (const id of [359,378]) {
        const {src,foe,use,weapon,hit} = setup(id);
        holder(foe);
        const w = weapon("Shadow Tendril");
        foe.x = 600;
        await hit(w); await use();
        assert.equal(cards().length,0);
        foe.x = 100;
        await hit(w); await use();
        assert.equal(cards().length,0);
        let step;
        src.update = async (changes,opts) => {step = opts[ID].step;Object.assign(src,changes);};
        await hit(w); await use();
        assert.ok(step);
        const card = cards()[0];
        assert.equal(card.check.statistic,"acrobatics");
        assert.equal(card.targets[0].dc,25);
        await applyNote(card);
        const [e] = foe.actor.itemTypes.effect;
        assert.equal(e.system.rules[0].uuid,src.uuid);
        assert.equal(e.system.rules[1].affects,"target");
        assert.deepEqual(posted.at(-1).whisper,["gm"]);
        src.update = async changes => Object.assign(src,changes);
        foe.x = 500;
        await followShadow(foe,{x:500});
        assert.equal(src.x,500);
        let rolls = 0;
        src.actor.getStatistic = () => ({dc:{value:21}});
        foe.actor.getStatistic = slug => ({ roll: async options => {
            assert.equal(slug,"reflex");
            assert.equal(options.dc.value,21);
            assert.equal(options.rollMode,"gmroll");
            return {options:{degreeOfSuccess:++rolls}};
        }});
        const combat = {started:true,combatant:{token:src},combatants:[{token:foe}]};
        game.combats = [combat];
        await previousCheck(link());
        assert.equal(rolls,0);
        combat.combatant.token = foe;
        await previousCheck(link());
        assert.equal(foe.actor.itemTypes.effect.length,1);
        await previousCheck(link());
        assert.equal(foe.actor.itemTypes.effect.length,0);
        game.combats = null;
    }
});

test("Poison Tooth binds damage and embeds a dedicated grant. Medicine removes only this tooth", async () => {
    const {src,foe,weapon,use,hit} = setup(454);
    holder(foe);
    const w = weapon("Jaws",false,["unarmed"]);
    await hit(w); await damage(w,foe,1,"other"); await use();
    assert.equal(cards().length,0);
    await hit(w); await damage(w,foe); await use();
    const card = cards()[0];
    assert.equal(card.plan.resolution.outcomes.success.damage.formulas[0].formula,"2d6[persistent,bleed]");
    await applyNote(card);
    const [e] = foe.actor.itemTypes.effect;
    assert.equal(e.system.rules[0].onDeleteActions.granter,"cascade");
    assert.equal(e.system.rules[0].alterations[0].value,1);
    foe.actor.itemTypes.condition.push({slug:"persistent-damage"},{slug:"drained",value:2});
    canvas.tokens = {controlled:[{document:src}]};
    let rolls = 0;
    src.actor.getStatistic = slug => ({roll: async options => {
        assert.equal(slug,"medicine");
        assert.equal(options.dc.value,29);
        return {options:{degreeOfSuccess:++rolls}};
    }});
    await previousCheck(link());
    assert.equal(foe.actor.itemTypes.effect.length,1);
    await Promise.all([previousCheck(link()),previousCheck(link())]);
    assert.equal(rolls,2);
    assert.equal(foe.actor.itemTypes.effect.length,0);
    assert.equal(foe.actor.itemTypes.condition.length,2);
});

test("A replacement, a later turn or the wrong origin never qualifies", async () => {
    for (const mode of ["swap","turn","origin"]) {
        const {src,foe,weapon,use,hit} = setup(454);
        const w = weapon("Jaws");
        const combat = {id:"C", started:true,round:1,turn:0,combatants:[{token:src}]};
        game.combats = [combat];
        await hit(w); await damage(mode === "origin" ? weapon("Claw") : w,foe);
        if (mode === "turn") combat.turn++;
        if (mode === "swap") foe.actor = tokenOf("new").actor;
        await use();
        assert.equal(cards().length,0,mode);
        game.combats = null;
    }
});
