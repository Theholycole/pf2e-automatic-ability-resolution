import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const ID = "pf2e-automatic-ability-resolution";
const FIX = JSON.parse(fs.readFileSync(new URL("./fixtures/bond.json", import.meta.url)));
const posted = [];
const warns = [];
const users = [{ id: "gm", isGM: true, isSelf: true }];
const scene = { uuid: "Scene.t", id: "t", grid: { size: 100, distance: 5 }, tokens: [] };
const tokenOf = (name, x = 100, ac = 25) => {
    const actor = { uuid: `Actor.${name}`, name, type: "npc", traits: new Set(), system: { attributes: { hp: { value: 30, max: 30 }, ac: { value: ac } } }, itemTypes: { action: [], condition: [], effect: [] }, conditions: Object.assign([], {active:[]}), isOfType: (kind) => kind === "creature" };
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

const damage = (w, t, lost = 1, actor = t.actor.uuid) => live.seriesAfterDamage({token:t,flags:{pf2e:{
    context:{type:"damage-taken"}, origin:{uuid:w.uuid}, appliedDamage:{uuid:actor,updates:[{path:"system.attributes.hp.temp",value:lost}]}
}}});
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
import {cardHTML} from "../src/live/card.js";
const dialog=foundry.applications.api.DialogV2;
test("Parasitic Bond needs this turn's Thorn Spike and positive damage to the struck actor",async()=>{
    for (const id of [397,400]) for (const mode of ["ok","none","miss","resist","wrong","other","swap","skill"]) {
        const t=setup(id), w=t.weapon(mode==="wrong"?"Branch":"Thorn Spike",true);
        await t.hit(w,mode==="miss"?"failure":"criticalSuccess");
        if (mode!=="none") await damage(w,t.foe,mode==="resist"?0:3,mode==="other"?"Actor.other":t.foe.actor.uuid);
        if (mode==="swap") t.foe.actor=tokenOf("replacement").actor;
        if (mode==="skill") await live.cardsForRiders({token:t.src,flags:{pf2e:{context:{type:"skill-check"}}}});
        await t.use();
        assert.equal(cards().length,Number(mode==="ok"),id+" "+mode);
        if(mode==="ok"){
            const c=cards()[0];
            assert.equal(c.check.dc,22);
            assert.equal(c.plan.lockTargets,true);
            assert.equal(c.plan.resolution.outcomes.failure.noteEffects.length,1);
            assert.equal(c.plan.resolution.outcomes.criticalFailure.noteEffects.length,1);
            assert.equal(c.targets[0].actorUuid,t.foe.actor.uuid);
        }
    }
});
async function bond() {
    const t=setup(397), w=t.weapon("Thorn Spike",true);
    await t.hit(w);await damage(w,t.foe);await t.use();
    const c=cards()[0]; c.targets[0].degree="failure";c.applicationId="bond"+round;
    holder(t.src);
    return {t,c,msg:{getFlag:()=>c}};
}
test("The GM split uses final damage, rounds down for the source and gives the remainder to the victim",async()=>{
    const {t,c,msg}=await bond();
    await applyNote(c);c.status="applied";
    assert.match(cardHTML(c),/split-bond/);
    const e=t.src.actor.itemTypes.effect[0];
    assert.equal(e.system.duration.expiry,"turn-end");
    assert.equal(e.system.duration.value,1);
    const amounts=[];
    foundry.utils={randomID:()=>String(round)};
    Hooks.off=()=>{};
    for(const token of [t.src,t.foe]) token.actor.applyDamage=async opts=>{
        amounts.push([token.name,opts.damage,opts.final,opts.skipIWR]);
        hooks.preCreateChatMessage.at(-1)({flags:{pf2e:{context:{type:"damage-taken",options:[...opts.rollOptions]},
            appliedDamage:{uuid:token.actor.uuid,updates:[{path:"system.attributes.hp.value",value:opts.damage}]}}}});
    };
    for(const n of [null,11,1]){dialog.wait=async()=>n;await live.asGM(msg,"split-bond");}
    assert.deepEqual(amounts,[[t.src.name,5,true,true],[t.foe.name,6,true,true],[t.foe.name,1,true,true]]);
    e.isExpired=true;
    await assert.rejects(live.asGM(msg,"split-bond"),/no longer/);
});
test("A bond creation veto, expired link or participant change cannot redirect damage",async()=>{
    const {t,c,msg}=await bond();
    t.src.actor.createEmbeddedDocuments=async()=>[];
    await assert.rejects(applyNote(c),/not recorded/);
    holder(t.src);await applyNote(c);c.status="applied";
    dialog.wait=async()=>{t.foe.actor=tokenOf("swap").actor;return 12;};
    await assert.rejects(live.asGM(msg,"split-bond"),/participant/);
});
test("Dictum originates at a living scalescribed creature up to 120 feet away, reaches 15 feet, and uses real Jaws results",async()=>{
    for(const mode of ["self","hit","crit","miss","cancel","dead","far","reach","level","swap","moved","ranged","switch","wrong"]) {
        const t=setup(153), rune=tokenOf("rune",2400);
        t.foe.x=mode==="self"?300:2700;
        if(mode!=="self") scene.tokens.push(rune);
        if(mode==="far") rune.x+=100;
        if(mode==="reach") t.foe.x+=100;
        if(mode==="dead") rune.actor.modeOfBeing="undead";
        if(mode==="level"){rune.level="upper"; t.foe.level=t.src.level="ground";}
        if(mode==="switch") t.src.actor.rollOptions.all["devourers-dictum"]=true;
        dialog.wait=async()=>mode==="cancel"?null:0;
        await t.use();
        if(mode==="moved") rune.x-=100;
        if(mode==="swap") rune.actor=tokenOf("other").actor;
        await t.hit(t.weapon(mode==="wrong"?"Claw":"Jaws",mode==="ranged"),mode==="crit"?"criticalSuccess":mode==="miss"?"failure":"success");
        assert.equal(cards().length,Number(["self","crit","hit"].includes(mode)),mode);
        if(cards().length){
            const c=cards()[0];
            assert.equal(c.targets[0].actorUuid,t.foe.actor.uuid);
            assert.equal(c.plan.resolution.outcomes[c.targets[0].degree].damage.formulas[0].formula,mode==="crit"?"2*(2d8)[void]":"2d8[void]");
        }
    }
});
test("A real Core resolution binds only on failed saves and only once, with the hidden row private",async()=>{
    const { resolveSave }=await import("../../pf2e-resolution-core/src/index.js");
    game.modules.get=id=>id==="pf2e-resolution-core"?{api:{registry:{resolve:resolveSave}}}:null;
    for(const d of ["failure","criticalFailure","success","criticalSuccess"]){
        const t=setup(400),w=t.weapon("Thorn Spike",true);
        t.foe.hidden=true;holder(t.src);
        await t.hit(w);await damage(w,t.foe);await t.use();
        let state=cards()[0];
        assert.ok(state.gmOnly && state.check.secret);
        state.targets[0].degree=d;
        const msg={id:"card"+round,getFlag:()=>state,update:async data=>{state=data["flags."+ID+".card"]??state;return msg;}};
        await live.asGM(msg,"apply");await live.asGM(msg,"apply");
        const held=["failure","criticalFailure"].includes(d);
        assert.equal(t.src.actor.itemTypes.effect.length,Number(held));
        assert.equal(cardHTML(state).includes("split-bond"),held);
    }
});
