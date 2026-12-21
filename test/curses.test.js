import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { compileAbility } from "../src/compiler/index.js";
import { playAbility, asGM, stateOf, setUpLivePlay } from "../scripts/live.js";
import { resolveSave } from "../../pf2e-resolution-core/src/index.js";

const ID = "pf2e-automatic-ability-resolution";
const fixture = JSON.parse(fs.readFileSync(new URL("./fixtures/curses.json", import.meta.url)));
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
                for (const e of data) {
                    e.id = "effect"+ ++sequence;
                    e.delete = async () => this.itemTypes.effect.splice(this.itemTypes.effect.indexOf(e),1);
                    e.update = async values => {
                        if (values["system.rules"]) e.system.rules=values["system.rules"];
                        if (values["flags."+ID+".curse.last"]) e.flags[ID].curse.last=game.time.worldTime;
                    };
                    this.itemTypes.effect.push(e);
                }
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
const list = c => c.a.actor.itemTypes.effect;
const curse = c => list(c).find(e=>e.flags[ID].curse);
const immunity = c => list(c).find(e=>e.flags[ID].immunity);

test("Both hags leave source immunity regardless of degree and only roll on later events", async()=>{
    for (const id of [132,433]) {
        const c=setup(id);
        c.a.x=700;
        await c.use(c.a);
        c.a.x=600;
        await c.use(c.a,c.b);
        assert.equal(c.cards.length,0);
        await c.use(c.a);
        const card=c.cards[0];
        assert.equal(stateOf(card).check.dc,id===132?28:30);
        await c.apply(card,"failure");
        assert.equal(immunity(c).flags[ID].immunity.source,c.actor.uuid);
        assert.equal(curse(c).system.level.value,c.actor.level);
        assert.deepEqual(c.rolls,[]);
        assert.match(card.content,/curse-night/);
        game.pf2e.CheckModifier=class {};
        game.pf2e.Check={roll:async (_,args)=>{c.rolls.push([args.dc.value,args.messageMode]);return {total:14};}};
        await asGM(card,"curse-night");
        await asGM(card,"curse-burial");
        assert.deepEqual(c.rolls,[[15,"gm"],[15,"gm"]]);
        await asGM(card,"curse-release");
        assert.equal(curse(c),undefined);
        assert.equal(list(c).length,1);
        await c.use(c.b);
        await c.apply(c.cards[1],"success");
        assert.equal(c.b.actor.itemTypes.effect.length,1);
        assert.equal(c.b.actor.itemTypes.effect[0].system.duration.value,24);
    }
});

test("Idols confirms possession and only changes its own grant, with all-herecite immunity",async()=>{
    const c=setup(151);
    const old={slug:"stupefied",value:3};
    c.a.actor.itemTypes.condition.push(old);
    c.a.disposition=-1;
    await c.use(c.a);
    assert.equal(c.cards.length,0);
    c.a.disposition=1;
    await c.use(c.a);
    const card=c.cards[0];
    assert.equal(stateOf(card).check.dc,29);
    await c.apply(card,"criticalFailure");
    assert.equal(immunity(c).flags[ID].immunity.source,null);
    assert.equal(curse(c).system.rules[0].alterations[0].value,2);
    c.answers.yes=false;
    await asGM(card,"curse-objects");
    assert.deepEqual(curse(c).system.rules,[]);
    assert.deepEqual(c.a.actor.itemTypes.condition,[old]);
    c.answers.yes=true;
    await asGM(card,"curse-objects");
    assert.equal(curse(c).system.rules[0].inMemoryOnly,true);
    assert.equal(list(c).length,2);
});

test("Black Cat requires low HP and sight, one use per round, native misfortune, hourly saves",async()=>{
    const c=setup(159);
    c.docs.set(c.plan.curse.effect,fixture[159].effect);
    c.actor.system.attributes.hp.value=98;
    await c.use(c.a);
    c.actor.system.attributes.hp.value=97;
    c.answers.yes=false;
    await c.use(c.a);
    assert.equal(c.cards.length,0);
    c.answers.yes=true;
    await Promise.all([c.use(c.a),c.use(c.b)]);
    assert.equal(c.cards.length,1);
    const card=c.cards[0];
    await c.apply(card,"failure");
    assert.deepEqual(curse(c).system.rules,[{key:"RollTwice",selector:["attack","saving-throw"],keep:"lower",removeAfterRoll:false}]);
    const saves=[];
    c.a.actor.saves={will:{roll:async args=>{saves.push([args.dc.value,args.messageMode]);return {options:{degreeOfSuccess:saves.length}};}}};
    const hour=()=>asGM(card,"curse-hour");
    await hour();
    assert.equal(saves.length,0);
    game.time.worldTime=3600;
    await Promise.all([hour(),hour()]);
    assert.equal(saves.length,1);
    assert.ok(curse(c));
    game.time.worldTime=7200;
    await hour();
    assert.deepEqual(saves,[[32,"gm"],[32,"gm"]]);
    assert.equal(curse(c),undefined);
    assert.equal(immunity(c).system.duration.value,24);
    await assert.rejects(hour(),/no longer active/);
});

test("Resentful Possession only accepts living targets and prompts separately per ally spell",async()=>{
    const c=setup(292);
    c.a.actor.modeOfBeing="undead";
    await c.use(c.a);
    assert.equal(c.cards.length,0);
    c.a.actor.modeOfBeing="living";
    await c.use(c.a);
    await c.use(c.b);
    assert.equal(c.cards.length,1);
    const card=c.cards[0];
    assert.equal(stateOf(card).check.dc,42);
    await c.apply(card,"criticalFailure");
    assert.equal(list(c).length,1);
    assert.equal(curse(c).system.duration.value,24);
    assert.match(card.content,/curse-spell/);
    assert.equal(c.rolls.length,0);
    globalThis.Roll=class {
        constructor(_,data){this.total=10+data.modifier;this.dice=[{total:10}];}
        async evaluate(){return this;}
        async toMessage(_,options){c.rolls.push(options.messageMode);}
    };
    for (const rank of [8,9]) {
        c.answers.dose=[32,rank];
        await asGM(card,"curse-spell");
        assert.match([...game.messages.values()].at(-1).content,rank===8?/no effect/:/can affect/);
    }
    assert.deepEqual(c.rolls,["gm","gm"]);
    curse(c).isExpired=true;
    await assert.rejects(asGM(card,"curse-spell"),/no longer active/);
});

test("Vetoed writes cannot claim a curse or grant an event button or a false immunity receipt",async()=>{
    const c=setup(132);
    c.a.actor.createEmbeddedDocuments=async()=>[];
    await c.use(c.a);
    const card=c.cards[0];
    await c.apply(card,"failure");
    assert.match(card.content,/was not created/);
    assert.match(card.content,/mark the 24-hour immunity by hand/);
    assert.doesNotMatch(card.content,/curse-night|gets a note/);
});

test("A refused hourly timestamp still holds the hour and a late success still removes misfortune",async()=>{
    const c=setup(159);
    c.docs.set(c.plan.curse.effect,fixture[159].effect);
    await c.use(c.a);
    const card=c.cards[0];
    await c.apply(card,"criticalFailure");
    curse(c).update=async()=>null;
    let attempts=0;
    c.a.actor.saves={will:{roll:async()=>({options:{degreeOfSuccess:++attempts}})}};
    game.time.worldTime=3600;
    await asGM(card,"curse-hour");
    await asGM(card,"curse-hour");
    assert.equal(attempts,1);
    game.time.worldTime=7200;
    await asGM(card,"curse-hour");
    assert.equal(curse(c),undefined);
    assert.ok(immunity(c));
});

test("A changed target during sight confirmation and a refused post spend no round",async()=>{
    const c=setup(159);
    c.docs.set(c.plan.curse.effect,fixture[159].effect);
    const target=c.a.actor;
    foundry.applications.api.DialogV2.confirm=async()=>{c.a.actor=c.b.actor;return true;};
    await c.use(c.a);
    c.a.actor=target;
    foundry.applications.api.DialogV2.confirm=async()=>true;
    c.answers.veto=true;
    await c.use(c.a);
    c.answers.veto=false;
    await c.use(c.a);
    assert.equal(c.cards.length,1);
    await c.apply(c.cards[0],"success");
    assert.equal(curse(c),undefined);
    assert.ok(immunity(c));
});

test("The rendered GM event control remains usable for the next event and is hidden from players",async()=>{
    const c=setup(151);
    await c.use(c.a);
    const card=c.cards[0];
    await c.apply(card,"failure");
    const hooks={};
    Hooks.on=(name,callback)=>{hooks[name]=callback;};
    globalThis.document={getElementById:()=>true,querySelectorAll:()=>[]};
    setUpLivePlay({compileItem:compileAbility,loaded:Promise.resolve()});
    const render=()=>{
        const button={dataset:{aarAction:"curse-objects",gmOnly:"true"},closest:()=>null,
            addEventListener(_,fn){this.press=()=>fn({preventDefault(){}});},remove(){this.removed=true;}};
        hooks.renderChatMessageHTML(card,{querySelectorAll:s=>s==="[data-aar-action]"?[button]:[]});
        return button;
    };
    const button=render();
    c.answers.yes=false;
    await button.press();
    assert.equal(button.disabled,false);
    assert.equal(curse(c).system.rules.length,0);
    c.answers.yes=true;
    await button.press();
    assert.equal(curse(c).system.rules.length,1);
    game.user.isGM=false;
    assert.equal(render().removed,true);
});
