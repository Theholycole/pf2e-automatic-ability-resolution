import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { compileAbility } from "../src/compiler/index.js";
import { playAbility, asGM, stateOf } from "../scripts/live.js";
import { resolveSave } from "../../pf2e-resolution-core/src/index.js";

const ID = "pf2e-automatic-ability-resolution";
const fixture = JSON.parse(fs.readFileSync(new URL("./fixtures/exposure.json", import.meta.url)));
let sequence = 0;
function setup(id) {
    const {item, actor:name, others, pack} = structuredClone(fixture[id]);
    const docs = new Map(), warnings = [], rolls = [], cards = [], answers = { yes:true, dose:"0" };
    const scene = { id:"s", uuid:"Scene.s", grid:{size:100,distance:5}, tokens:[] };
    const gm = { id:"gm", isGM:true, isSelf:true };
    const token = (name,x) => {
        const actor = { name, type:"npc", uuid:"Actor." + ++sequence, modeOfBeing:"living", level:12,
            itemTypes:{condition:[],effect:[]}, items:[], traits:new Set(), isOfType: kind => kind === "creature",
            system:{attributes:{hp:{value:30,max:30}}}, async createEmbeddedDocuments(_,data) {
                this.itemTypes.effect.push(...data);
                return data;
            }, async update(data) { this.system.attributes.hp.value = data["system.attributes.hp.value"]; } };
        const t = { actor, name, uuid:"Scene.s.Token." + sequence, parent:scene, x, y:0, width:1, height:1, disposition:x ? 1 : -1 };
        docs.set(t.uuid,t); docs.set(actor.uuid,actor); scene.tokens.push(t);
        return t;
    };
    const source = token(name,0), a = token("A",100), b = token("B",200);
    const actor = source.actor;
    for (const i of [item,...others]) {
        i.actor = actor; i.uuid = actor.uuid + ".Item." + i._id; i.documentName = "Item";
        i.update = async data => { i.system.quantity = data["system.quantity"]; };
        i.delete = async () => { actor.items.splice(actor.items.indexOf(i),1); docs.delete(i.uuid); };
        docs.set(i.uuid,i); actor.items.push(i);
    }
    const messages = new Map();
    const plan = compileAbility(item,{actor,pack});
    const combat = { id:"C" + sequence, started:true, round:1, turn:0, turns:[{actor}], combatants:[{token:source,actor}] };
    Object.assign(globalThis,{
        game:{user:gm, users:Object.assign([gm],{activeGM:gm}), messages, modules:{get:key=>key==="pf2e-resolution-core"?{api:{registry:{resolve:resolveSave}}}:null},
            pf2e:{ConditionManager:{getCondition:slug=>({name:slug,uuid:"Compendium."+slug})}}, time:{worldTime:0}, combat, combats:[combat] },
        ui:{notifications:{ warn:text=>warnings.push(text) }},
        Hooks:{callAll(){}}, foundry:{applications:{api:{DialogV2:{confirm:async()=>answers.yes,wait:async()=>answers.dose}}}},
        fromUuid:async uuid=>docs.get(uuid), fromUuidSync:uuid=>docs.get(uuid),
        Roll: class { constructor(formula){rolls.push(formula);} async evaluate(){return {total:4};} },
        ChatMessage:{getSpeaker:()=>({alias:"GM"}),getWhisperRecipients:()=>[gm],create:async data=>{
            if (answers.veto) return null;
            const m = {id:"m"+ ++sequence,...data,getFlag:(scope,key)=>m.flags?.[scope]?.[key],
                async update(values) { if (answers.noUpdate) return null;
                    this.content=values.content; this.flags[ID].card=values["flags."+ID+".card"]; return this; }};
            messages.set(m.id,m);
            if (stateOf(m)) cards.push(m);
            return m;
        }}
    });
    const use = (...targets) => playAbility(item,plan,source,targets);
    const apply = async (card,...degrees) => {
        stateOf(card).targets.forEach((t,i)=>{ if (degrees[i]) Object.assign(t,{degree:degrees[i],total:12,natural:5}); });
        return asGM(card,"apply",null,{});
    };
    return {use,apply,source,actor,a,b,cards,plan,others,warnings,answers,rolls,combat,token,docs};
}
const bleed = {slug:"persistent-damage",system:{persistent:{damageType:"bleed"}},active:true};

test("Splash Poison spends one chosen dose on post. Only a failed Reflex opens the poison's own locked save",async()=>{
    const c = setup(109);
    const dose = c.others[0];
    await c.use(c.a);
    c.a.actor.itemTypes.condition.push({...bleed,active:false});
    await c.use(c.a);
    c.a.actor.itemTypes.condition.push(bleed);
    c.a.x=300;
    await c.use(c.a);
    c.a.x=100;
    c.answers.dose = null;
    await c.use(c.a);
    c.answers.dose="0";
    c.answers.veto=true;
    await c.use(c.a);
    assert.equal(dose.system.quantity,2);
    assert.equal(c.cards.length,0);
    c.answers.veto=false;
    await c.use(c.a);
    assert.equal(dose.system.quantity,1);
    await c.apply(c.cards[0],"success");
    assert.equal(c.cards.length,1);
    await c.use(c.a);
    assert.ok(!c.actor.items.includes(dose));
    await c.apply(c.cards[1],"criticalFailure");
    const saved = stateOf(c.cards[2]);
    assert.equal(saved.ability.name,"Blackfinger Blight");
    assert.equal(saved.check.statistic,"fortitude");
    assert.equal(saved.check.dc,32);
    assert.equal(saved.plan.lockTargets,true);
    await c.apply(c.cards[2],"failure");
    assert.match(c.cards[2].content,/stage 1/);
    assert.deepEqual(c.rolls,[]);
});

test("Spray Pollen gathers failures, rolls recharge once and never treats a failed Reflex as a failed Fortitude",async()=>{
    const c=setup(459);
    const third=c.token("C",300);
    await c.use(c.a,c.b,third);
    const parent=c.cards[0];
    assert.deepEqual(stateOf(parent).plan.targeting.area,{type:"cone",value:40});
    await Promise.all([c.apply(parent,"success","failure","criticalFailure"),c.apply(parent)]);
    assert.equal(c.cards.length,2);
    const child=stateOf(c.cards[1]);
    assert.deepEqual(child.targets.map(t=>[t.name,t.degree]),[["B",null],["C",null]]);
    assert.equal(child.check.statistic,"fortitude");
    assert.equal(child.check.dc,25);
    assert.equal(child.plan.lockTargets,true);
    assert.deepEqual(c.rolls,["1d6"]);
    await c.apply(c.cards[1],"success","criticalFailure");
    assert.deepEqual(c.rolls,["1d6"]);
    assert.equal(c.actor.itemTypes.effect.length,1);
    assert.match(c.cards[1].content,/stage 2/);
});

test("Cloud of Plague is a living emanation at 0 HP, with one GM-confirmed death among failures", async()=>{
    const c=setup(212);
    const far=c.token("Far",400), undead=c.token("Undead",100);
    undead.actor.modeOfBeing="undead";
    c.b.hidden=true;
    c.a.disposition=-1;
    await c.use(far);
    assert.equal(c.cards.length,0);
    c.actor.system.attributes.hp.value=0;
    await c.use(far);
    const card=c.cards[0];
    assert.deepEqual(stateOf(card).targets.map(t=>t.name),["A","B"]);
    assert.deepEqual(card.whisper,["gm"]);
    await c.apply(card,"failure","criticalFailure");
    assert.match(card.content,/stage 1/);
    assert.match(card.content,/stage 2/);
    const revive=id=>asGM(card,"plague-return",id,{});
    await assert.rejects(revive("t0"),/confirmed dead/);
    c.a.actor.isDead=true;
    c.answers.yes=false;
    await assert.rejects(revive("t0"),/No return/);
    c.answers.yes=true;
    c.answers.noUpdate=true;
    await assert.rejects(revive("t0"),/No HP/);
    assert.equal(c.actor.system.attributes.hp.value,0);
    c.answers.noUpdate=false;
    await revive("t0");
    assert.equal(c.actor.system.attributes.hp.value,30);
    assert.doesNotMatch(card.content,/data-aar-action="plague-return"/);
    await assert.rejects(revive("t1"),/again/);
});

test("Focus Spores counts only an active grant by this sporescout, and posts once per source round",async()=>{
    const c=setup(539);
    const effects=c.a.actor.itemTypes.effect;
    const mark={slug:"stupefied",sourceActorUuid:c.actor.uuid,ability:c.others[0].uuid};
    const effect=timedCondition=>({flags:{[ID]:{timedCondition}}});
    effects.push(effect({...mark,ability:"unrelated"}),effect({...mark,sourceActorUuid:"other"}),{...effect(mark),isExpired:true});
    c.a.actor.traits.add("plant");
    c.answers.yes=false;
    await c.use(c.a);
    c.answers.yes=true;
    c.a.x=500;
    await c.use(c.a);
    c.a.x=100;
    assert.equal(c.cards.length,0);
    await Promise.all([c.use(c.a),c.use(c.b)]);
    assert.equal(c.cards.length,1);
    assert.equal(stateOf(c.cards[0]).check.bonus.value,-2);
    await c.apply(c.cards[0],"criticalFailure");
    assert.equal(effects.at(-1).system.duration.unit,"minutes");
    assert.equal(effects.at(-1).system.rules[0].alterations[0].value,2);
    c.combat.round++;
    await c.use(c.a);
    assert.equal(stateOf(c.cards[1]).check.kind,"automatic");
    await c.apply(c.cards[1]);
    assert.equal(effects.at(-1).flags[ID].timedCondition.slug,"controlled");
    assert.equal(effects.at(-1).system.duration.expiry,"turn-start");
    assert.equal(effects.at(-1).system.context.origin.actor,c.actor.uuid);
});

test("A refused poison save retries on the original token, without another charge or a second save", async () => {
    const c = setup(109);
    c.a.actor.itemTypes.condition.push(bleed);
    await c.use(c.a);
    const parent = c.cards[0];
    c.answers.veto = true;
    await c.apply(parent, "failure");
    assert.equal(stateOf(parent).pendingStages.length, 1);
    c.answers.veto = false;
    const original = c.a.actor;
    c.a.actor = c.b.actor;
    await asGM(parent, "stage");
    assert.equal(c.cards.length, 1);
    c.a.actor = original;
    await Promise.all([asGM(parent, "stage"), asGM(parent, "stage")]);
    assert.equal(c.cards.length, 2);
    assert.equal(stateOf(c.cards[1]).targets[0].actorUuid, original.uuid);
    assert.equal(c.others[0].system.quantity, 1);
});

test("A dose removed during token revalidation cannot fund an exposure", async () => {
    const c = setup(109);
    c.a.actor.itemTypes.condition.push(bleed);
    const lookup = globalThis.fromUuid;
    globalThis.fromUuid = async uuid => {
        if (uuid === c.a.uuid) await c.others[0].delete();
        return lookup(uuid);
    };
    await c.use(c.a);
    assert.equal(c.cards.length, 0);
});
