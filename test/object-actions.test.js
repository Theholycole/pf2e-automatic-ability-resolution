import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { compileAbility } from "../src/compiler/index.js";
import { playAbility, asGM, stateOf } from "../scripts/live.js";
import { resolveSave } from "../../pf2e-resolution-core/src/index.js";

const ID = "pf2e-automatic-ability-resolution";
const fixture = JSON.parse(fs.readFileSync(new URL("./fixtures/objects.json", import.meta.url)));
let sequence = 0;
function setup(id) {
    const {item, actor:name, level, pack} = structuredClone(fixture[id]);
    const docs = new Map(), warnings = [], rolls = [], cards = [], answers = { yes:true, confirmed:true, subject:"Vial", distance:5,count:0 };
    const scene = { id:"s", uuid:"Scene.s", grid:{size:100,distance:5}, tokens:[] };
    const gm = { id:"gm", isGM:true, isSelf:true };
    const token = (name,x) => {
        const actor = { name, type:"npc", uuid:"Actor." + ++sequence, modeOfBeing:"living", level,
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
    for (const i of [item]) {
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
        Hooks:{callAll(){}}, foundry:{applications:{api:{DialogV2:{confirm:async()=>answers.yes,prompt:async options=>{answers.dialog=options;return answers;}}}}},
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
    return {use,apply,source,actor,a,b,cards,plan,item,warnings,answers,rolls,combat,token,docs};
}

test("Every assigned action compiles, including the ghost's level-based DC and each dragon's printed DC",()=>{
    const rows={240:["reflex",25],290:["will",21],323:["reflex",40],567:["fortitude",41],
        253:["will",41],314:["will",28],316:["will",35],318:["will",28],319:["will",35],494:["will",31]};
    for (const [id,expected] of Object.entries(rows)) {
        const {plan}=setup(id);
        assert.ok(plan.objectAction);
        const check=plan.resolution.check;
        assert.deepEqual([check.statistic,check.against.value],expected);
        assert.equal(plan.lockTargets,true);
    }
});

test("Drain Potion needs confirmation, reach and one bearer. Declined or unheld gives no roll",async()=>{
    const c=setup(240);
    c.answers.confirmed=false;
    await c.use(c.a);
    c.answers.confirmed=true;
    await c.use(c.a,c.b);
    await c.use(c.b);
    c.answers.distance=10;
    await c.use();
    assert.equal(c.cards.length,0);
    c.answers.subject="<b>Healing potion</b>";
    await c.use(c.a);
    const card=c.cards[0];
    assert.match(card.content,/&lt;b&gt;/);
    assert.deepEqual(card.whisper,["gm"]);
    assert.equal(stateOf(card).check.dc,25);
    await c.apply(card,"success");
    assert.match(card.content,/protected/);
    c.answers.declined=true;
    await c.use(c.a);
    c.answers.distance=0;
    await c.use();
    assert.equal(c.cards.length,3);
    for(const m of c.cards.slice(1)){
        assert.equal(stateOf(m).noSave,true);
        assert.deepEqual(stateOf(m).targets,[]);
        assert.match(m.content,/dose internally/);
    }
    assert.equal(c.a.actor.items.length,0);
});

test("Corrupt Water rechecks distance and identity, logs one use for the day and never double debits the sheet",async()=>{
    const c=setup(253);
    c.item.system.frequency.value=0;
    c.a.x=1900;
    await c.use(c.a);
    c.a.x=1800;
    const actor=c.a.actor;
    const dialog=foundry.applications.api.DialogV2;
    dialog.prompt=async()=>{c.a.actor=c.b.actor;return c.answers;};
    await c.use(c.a);
    c.a.actor=actor;
    dialog.prompt=async()=>c.answers;
    c.answers.veto=true;
    await c.use(c.a);
    assert.equal(c.cards.length,0);
    c.answers.veto=false;
    await Promise.all([c.use(c.a),c.use(c.b)]);
    assert.equal(c.cards.length,1);
    assert.equal(stateOf(c.cards[0]).check.dc,41);
    await c.apply(c.cards[0],"failure");
    assert.match(c.cards[0].content,/below level 21/);
    assert.match(c.cards[0].content,/befoul/);
    game.time.worldTime=86400;
    await c.use();
    assert.equal(c.cards.length,2);
    assert.equal(c.item.system.frequency.value,0);
    assert.equal(stateOf(c.cards[1]).noSave,true);
});

test("Inhabit Object has no unattended save. Recharge starts only on confirmed exit and survives repeated presses",async()=>{
    const c=setup(290);
    c.answers.distance=21;
    await c.use();
    c.answers.distance=20;
    await c.use();
    assert.equal(c.cards.length,1);
    const m=c.cards[0];
    assert.match(m.content,/at most 2/);
    assert.match(m.content,/object-exit/);
    assert.deepEqual(c.rolls,[]);
    await c.use(c.a);
    assert.equal(c.cards.length,1);
    const exit=()=>asGM(m,"object-exit");
    c.answers.yes=false;
    await assert.rejects(exit(),/continues/);
    c.answers.yes=true;
    await Promise.allSettled([exit(),exit()]);
    assert.deepEqual(c.rolls,["1d4"]);
    assert.equal(c.actor.itemTypes.effect.length,1);
    assert.equal(c.actor.itemTypes.effect[0].system.duration.value,4);
    assert.doesNotMatch(m.content,/object-exit/);
    await c.use();
    assert.equal(c.cards.length,1);
});

test("A bearer can resist the ghost. Only failed saves enable exit and a vetoed exit creates no timer",async()=>{
    const c=setup(290);
    await c.use(c.a);
    await c.apply(c.cards[0],"success");
    assert.doesNotMatch(c.cards[0].content,/object-exit/);
    await c.use(c.b);
    await c.apply(c.cards[1],"failure");
    const m=c.cards[1];
    assert.match(m.content,/object-exit/);
    assert.deepEqual(c.rolls,[]);
    c.answers.noUpdate=true;
    await assert.rejects(asGM(m,"object-exit"),/not saved/);
    assert.equal(c.actor.itemTypes.effect.length,0);
    c.answers.noUpdate=false;
    await asGM(m,"object-exit");
    assert.equal(c.actor.itemTypes.effect.length,1);
});

test("Twist requires the wielder, piercing hit and fewer than ten weapons. Drop and sheathe are distinct",async()=>{
    const c=setup(323);
    await c.use();
    c.answers.count=10;
    await c.use(c.a);
    c.answers.count=9;
    c.answers.confirmed=false;
    await c.use(c.a);
    assert.equal(c.cards.length,0);
    c.answers.confirmed=true;
    for(const [index,result] of ["failure","criticalFailure"].entries()){
        await c.use(c.a);
        await c.apply(c.cards[index],result);
        assert.match(c.cards[index].content,index?/Steep Weapon/:/adjacent square/);
    }
});

test("Lignification requires confirmation and only attended items get saves. Equipment stays untouched",async()=>{
    const c=setup(567);
    c.answers.confirmed=false;
    await c.use();
    assert.equal(c.cards.length,0);
    c.answers.confirmed=true;
    await c.use();
    assert.match(c.cards[0].content,/Hardness and HP/);
    assert.match(c.cards[0].content,/-2/);
    await c.use(c.a);
    assert.equal(stateOf(c.cards[1]).check.dc,41);
    await c.apply(c.cards[1],"failure");
    assert.match(c.cards[1].content,/Wood until dispelled/);
    assert.equal(c.a.actor.itemTypes.effect.length,0);
});

test("The real dialog callback treats thrown weapons and ammunition as automatic even with a thrower selected",async()=>{
    const c=setup(567);
    foundry.applications.api.DialogV2.prompt=async options=>{
        assert.match(options.content,/Dispel Magic/);
        assert.match(options.content,/name="thrown"/);
        assert.doesNotMatch(options.content,/@Check/);
        const fields={subject:{value:"  Cold steel dagger  "},confirmed:{checked:true},thrown:{checked:true}};
        return options.ok.callback(null,{form:{elements:fields}});
    };
    await c.use(c.a);
    const card=c.cards[0];
    assert.equal(stateOf(card).noSave,true);
    assert.match(card.content,/Thrown weapon or ammunition/);
    assert.deepEqual(c.rolls,[]);
});

test("Exit and next use serialize together, and a refused timer leaves a by-hand amount without replay",async()=>{
    const c=setup(290);
    await c.use();
    const m=c.cards[0];
    let release;
    const waiting=new Promise(r=>{release=r;});
    let entered;
    const started=new Promise(r=>{entered=r;});
    const create=c.actor.createEmbeddedDocuments.bind(c.actor);
    c.actor.createEmbeddedDocuments=async(...args)=>{entered();await waiting;return create(...args);};
    const exit=asGM(m,"object-exit");
    await started;
    const next=c.use();
    release();
    await Promise.all([exit,next]);
    assert.equal(c.cards.length,1);
    const other=setup(290);
    await other.use();
    other.actor.createEmbeddedDocuments=async()=>[];
    await asGM(other.cards[0],"object-exit");
    assert.match(other.warnings.join(" "),/4 rounds.*by hand/);
    await assert.rejects(asGM(other.cards[0],"object-exit"),/No active possession/);
    assert.deepEqual(other.rolls,["1d4"]);
});
