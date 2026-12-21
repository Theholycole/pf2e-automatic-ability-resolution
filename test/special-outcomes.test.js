import test from "node:test";
import assert from "node:assert/strict";
const { compileAbility, compileBasicActions } = await import("../src/compiler/index.js");
const BASIC = compileBasicActions((await (await import("../tools/leveldb.mjs")).readDocuments(`${process.env.HOME}/.local/share/FoundryVTT/Data/systems/pf2e/packs/actions`)).filter((doc) => doc.collection === "items"));
import fs from "node:fs";

const ID = "pf2e-automatic-ability-resolution";
const FIX = JSON.parse(fs.readFileSync(new URL("./fixtures/eight.json", import.meta.url)));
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
    const weapon = (name, isRanged = false, traits = []) => {
        const w = { name, isRanged, type: "melee", actor, uuid: item.uuid+"."+name, system: {traits:{value:traits}} };
        items.set(w.uuid,w);
        return w;
    };
    const hit = (w, outcome = "success") => attack(src, foe, w, outcome);
    return { plan, item, src, foe, use, hit, weapon };
}

const answers = (...list) => { foundry.applications.api.DialogV2.confirm = async () => list.shift(); };
const act = (t,...targets) => live.playAbility(t.item,t.plan,t.src,targets);
const combat = () => {
    game.combats = [{ id:"fight", started:true, scene, round:1, turn:0, turns:[], combatants: scene.tokens.map(token=>({token,tokenId:token.id})) }];
};
live.setUpLivePlay({compileItem:i=>compileAbility(i,{actor:i.actor}),basicActions:BASIC,loaded:Promise.resolve()});
const effects = a => { a.createEmbeddedDocuments = async (_,data)=>{a.itemTypes.effect.push(...data);return data;}; };
const formulas = (card,degree) => card.plan.resolution.outcomes[degree].damage?.formulas?.map(x=>x.formula) ?? [];
test("Nightmarish Attack uses only the bound melee dagger and distinguishes failure from critical failure", async()=>{
    for (const [outcome,expected] of [["failure","2d6[mental]"],["success","5d6[mental]"],["criticalSuccess","2*(5d6)[mental]"],["criticalFailure",null]]) {
        const t=setup(200);
        answers(true);
        await t.use();
        await t.hit(t.weapon("Dagger"),outcome);
        assert.deepEqual(cards().flatMap(c=>formulas(c,outcome)),expected?[expected]:[]);
    }
});
test("No native double bonus, no ranged dagger and no bypass of Dream Invasion",async()=>{
    for (const mode of ["switch","ranged","refuse"]) {
        const t=setup(200);
        t.src.actor.rollOptions.all["nightmarish-attack"]=mode==="switch";
        answers(mode!=="refuse");
        await t.use();
        await t.hit(t.weapon("Dagger",mode==="ranged"));
        assert.equal(cards().length,0);
    }
});
test("Bloody Mist needs recent blood, range and an unused round",async()=>{
    const t=setup(443);
    combat(); answers(false,true,true);
    await t.use(); assert.equal(cards().length,0);
    t.foe.x=300; await t.use();assert.equal(cards().length,0);
    t.foe.x=200; await Promise.all([t.use(),t.use()]);
    assert.equal(cards().length,1);
    assert.deepEqual(formulas(cards()[0],"criticalFailure"),["1d6[poison]","1d6[persistent,poison]"]);
    assert.equal(cards()[0].check.dc,25);
});
test("Darkening Poison needs the named weapon and actual loss. One charge, hidden save, temp HP counts",async()=>{
    for (const [id,name] of [[273,"Dagger"],[274,"Shortsword"]]) {
        const t=setup(id), a=t.src.actor;
        a.itemTypes.action=[t.item];
        await t.use();
        const w=t.weapon(name), other=t.weapon("Knife");
        const damage=(weapon,n)=>live.seriesAfterDamage({token:t.foe,flags:{pf2e:{context:{type:"damage-taken"},origin:{uuid:weapon.uuid},
            appliedDamage:{uuid:t.foe.actor.uuid,updates:[{path:"system.attributes.hp.temp",value:n}]}}}});
        await t.hit(other); await damage(other,4);
        await t.hit(w,"failure"); await damage(w,1);
        await t.hit(w); await damage(w,0);
        assert.equal(cards().length,0);
        t.foe.hidden=true;
        await t.hit(w); await damage(other,4);
        await Promise.all([damage(w,2),damage(w,2)]);
        assert.equal(cards().length,1);
        assert.equal(cards()[0].check.secret,true);
        assert.deepEqual(formulas(cards()[0],"failure"),["1d8[poison]"]);
        assert.equal(t.item.flags[ID].darkeningPoison,undefined);
    }
});
test("Drowning Melody compares counteract ranks and recharges even on a failure",async()=>{
    for (const [rank,pass] of [[3,true],[4,false]]) {
        const t=setup(285), a=t.src.actor;
        effects(a);
        foundry.applications.api.DialogV2.wait=async()=>[23,rank];
        a.getStatistic=k=>({roll:async opts=>{assert.equal(k,"performance");assert.equal(opts.messageMode,"gm");return {total:20,degreeOfSuccess:1};}});
        await t.use(); await t.use();
        assert.equal(a.itemTypes.effect.length,1);
        assert.equal(a.itemTypes.effect[0].system.duration.value,3);
        assert.match(gmLines(),pass?/Counteracted/:/Not counteracted/);
    }
});
test("Maintain Fate grants Quickened and targets only the origin when one exists",async()=>{
    game.pf2e={ConditionManager:{getCondition:slug=>({name:slug,uuid:"condition"})}};
    for (const origin of [true,false]) {
        const t=setup(545), a=t.src.actor;
        effects(a); answers(true);
        await act(t,...(origin?[t.foe]:[]));
        assert.equal(a.itemTypes.effect[0].flags[ID].timedCondition.slug,"quickened");
        assert.equal(cards().length,Number(origin));
        if(origin) {
            assert.equal(cards()[0].check.dc,44);
            const outcomes=cards()[0].plan.resolution.outcomes;
            assert.equal(outcomes.failure.noteEffects[0].once,true);
            assert.deepEqual(["failure","criticalFailure"].map(d=>outcomes[d].noteEffects[0].rules[0].removeAfterRoll),[true,false]);
        }
    }
});
test("Borrow Time allows either participant to resist, rejects non-devils and rolls back a refused heal",async()=>{
    for(const mode of ["willing","save","cancel","veto","late","wrong","low"]) {
        const t=setup(227), a=t.src.actor,b=t.foe.actor;
        if (mode!=="wrong") b.traits.add("devil");
        const hp=x=>x.system.attributes.hp;
        hp(b).value=1;
        if (mode==="low") hp(a).value=7;
        for (const x of [a,b]) {
            x.update=async patch=>{
                if(x===b && mode==="veto") return;
                hp(x).value=patch["system.attributes.hp.value"];
                if(mode==="late") throw Error("after");
            };
            x.getStatistic=k=>({roll:async opts=>{
                assert.equal(k,"fortitude");assert.equal(opts.dc.value,39);assert.equal(opts.rollMode,"gmroll");
                return mode==="cancel"?null:{total:x===b?45:20};
            }});
        }
        answers(true,mode!=="save",!["cancel","save"].includes(mode));
        await act(t,t.src,t.foe);
        assert.deepEqual([hp(a).value,hp(b).value],mode==="low"?[0,8]:["willing","late"].includes(mode)?[5,26]:[30,1],mode);
    }
});
function caster(a,mode,dest) {
    a.hasCondition=k=>k==="stupefied" || (mode!=="free" && k==="immobilized");
    const spell={id:"a",type:"spell",name:"Slow",baseRank:3,toObject:()=>({type:"spell",name:"Slow",system:{}})};
    const slot={max:2,prepared:[{id:"a",expended:!dest && mode==="spent"},{id:null,expended:false}]};
    const entry={id:"entry",name:"Spells",system:{prepared:{value:"prepared",flexible:!dest && mode==="flexible"},
        tradition:{value:!dest && mode==="divine"?"divine":"arcane"},slots:{slot3:slot}},update:async patch=>{
            if(mode==="veto" && dest) return;
            slot.prepared=patch["system.slots.slot3.prepared"];
            if(mode==="late") throw Error("after slot");
        }};
    a.items=new Map([["entry",entry],["a",spell]]);
    a.itemTypes.spellcastingEntry=[entry];
    a.itemTypes.spell=[spell];
    a.createEmbeddedDocuments=async (_,[copy])=>{
        if(copy.type==="effect"){a.itemTypes.effect.push(copy);return [copy];}
        if(mode==="create") return [];
        const made={...copy,id:"copy",delete:async()=>{a.items.delete("copy");a.itemTypes.spell.pop();}};
        a.items.set("copy",made);a.itemTypes.spell.push(made);
        if(mode==="late") throw Error("after copy");
        return [made];
    };
    return slot;
}
test("Arcane Absorption transfers matching prepared slots once and verifies immunity and late writes",async()=>{
    foundry.utils={randomID:()=>String(round)};
    for (const mode of ["ok","late","spent","save","free","veto","create","divine","flexible","swap","close"]) {
        const t=setup(519), a=t.foe.actor, b=t.src.actor;
        const from=caster(a,mode,false),to=caster(b,mode,true);
        answers(!["free","save","late"].includes(mode),true);
        foundry.applications.api.DialogV2.wait=async()=>{
            if(mode==="swap") t.foe.actor=tokenOf("other").actor;
            return mode==="close"?null:0;
        };
        a.getStatistic=k=>({roll:async opts=>{
            assert.equal(k,"will");assert.equal(opts.dc.value,37);assert.equal(opts.messageMode,"gm");
            return {total:mode==="save"?40:25};
        }});
        await t.use();
        const success=["ok","late"].includes(mode);
        assert.equal(from.prepared[0].expended,success || mode==="spent",mode);
        assert.equal(to.prepared[0].id,success?"copy":"a",mode);
        assert.equal(b.items.has("copy"),success,mode);
        assert.equal(to.prepared[1].id,null);
        assert.equal(a.itemTypes.effect.length,Number(success));
        if(success) {
            assert.equal(a.itemTypes.effect[0].system.duration.value,24);
            assert.equal(b.items.get("copy").system.location.heightenedLevel,3);
            await t.use();assert.match(warns.at(-1),/immunity/);
        }
    }
});
