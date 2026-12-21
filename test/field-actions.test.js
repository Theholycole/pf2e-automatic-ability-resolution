import test from "node:test";
import assert from "node:assert/strict";
const { compileAbility, compileBasicActions } = await import("../src/compiler/index.js");
const BASIC = compileBasicActions((await (await import("../tools/leveldb.mjs")).readDocuments(`${process.env.HOME}/.local/share/FoundryVTT/Data/systems/pf2e/packs/actions`)).filter((doc) => doc.collection === "items"));
import fs from "node:fs";

const ID = "pf2e-automatic-ability-resolution";
const FIX = JSON.parse(fs.readFileSync(new URL("./fixtures/routes.json", import.meta.url)));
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
test("Mimicry and Secret Spells compare one private roll with the eligible observers", async () => {
    for (const id of [236,392]) {
        const t = setup(id), b = tokenOf("second");
        scene.tokens.push(b);
        b.actor.getStatistic = () => ({dc:{value:40}});
        const rolls = [];
        t.src.actor.getStatistic = slug => ({roll:async opts=>{ rolls.push({slug,...opts}); return {total:30,dice:[{total:10}]}; }});
        answers(true,true,id===236);
        await act(t,t.foe,b);
        assert.equal(rolls.length,1);
        assert.equal(rolls[0].slug,id===236?"deception":"stealth");
        assert.equal(rolls[0].messageMode,"gm");
        assert.equal(rolls[0].rollMode,"gmroll");
        assert.equal(gmLines().includes("second"),id===236);
        assert.deepEqual(posted[0].whisper,["gm"]);
    }
});
test("Firearm Sabotage requires a free hand and keeps detection separate from reversal", async () => {
    const t = setup(352), rolls = [];
    t.src.actor.getStatistic = () => ({dc:{value:21}});
    t.foe.actor.getStatistic = slug => ({roll:async opts=>{rolls.push({slug,...opts});return {total:23};}});
    answers(false); await t.use(); assert.equal(rolls.length,0);
    answers(true,true); await t.use(); assert.match(gmLines(),/detects/);
    answers(true,false); await t.use(); assert.match(gmLines(),/reverses/);
    assert.deepEqual(rolls.map(r=>[r.slug,r.dc.value,r.messageMode]),[["perception",21,"gm"],["crafting",21,"gm"]]);
    assert.ok(posted.every(p=>p.whisper.includes("gm")));
});
test("Toss and Shoot measures the burst from the chosen intersection, including hidden occupants", async () => {
    const t = setup(305), far = tokenOf("outside",800), upper = tokenOf("upper",500);
    upper.level="upper"; t.src.level="ground"; t.foe.hidden=true; t.foe.x=500;
    scene.tokens.push(far,upper);
    document.addEventListener=()=>{};document.removeEventListener=()=>{};Hooks.off=()=>{};
    canvas.grid={ getTopLeftPoint:p=>({x:Math.floor(p.x/100)*100,y:Math.floor(p.y/100)*100}) };
    let x=900;
    canvas.stage={ on:(_,fn)=>queueMicrotask(()=>fn({getLocalPosition:()=>({x,y:0})})), off(){} };
    answers(true,true);
    await act(t,far);assert.equal(cards().length,0);
    x=500; await act(t,far);
    const c=cards()[0];
    assert.deepEqual(c.targets.map(r=>r.name),[t.foe.name]);
    assert.equal(c.gmOnly,true);
    assert.deepEqual(c.plan.resolution.outcomes.failure.damage.formulas.map(r=>r.formula),["1[splash,fire]","1[persistent,fire]"]);
});
test("Howling Bullet waits for the ranged Jax hit and centres on the victim", async () => {
    for (const mode of ["hit","miss","melee","far","noCombat"]) {
        const t=setup(309), other=tokenOf("other",800);
        t.foe.x=mode==="far"?1000:700;
        scene.tokens.push(other);
        if(mode!=="noCombat") combat();
        answers(true);
        await t.use();
        await t.hit(t.weapon("Jax",mode!=="melee"),mode==="miss"?"failure":"success");
        assert.equal(cards().length,Number(mode==="hit"),mode+" "+warns.join()+gmLines());
        if(mode==="hit") assert.deepEqual(cards()[0].targets.map(r=>r.name),["other"]);
    }
});
test("Project Calm has a single cost regardless of targets, and stops at drained 3", async () => {
    const t=setup(556), d={slug:"drained",value:1,active:true};
    t.src.actor.itemTypes.condition.push(d);
    game.pf2e={ConditionManager:{updateConditionValue:async (_,actor,v)=>{d.value=v;}}};
    scene.tokens.push(tokenOf("other",200));
    await act(t);
    assert.equal(cards()[0].targets.length,2);
    assert.equal(d.value,2);
    scene.tokens=[t.src]; await act(t);
    assert.equal(d.value,3);
    scene.tokens.push(t.foe); await act(t);
    assert.equal(cards().length,1); assert.match(warns.join(),/drained 3/);
});
test("Revel grants its own single Strike-only turn effect independently of witnesses", async () => {
    const t=setup(591), effects=t.src.actor.itemTypes.effect;
    game.pf2e={ConditionManager:{getCondition:slug=>({uuid:"condition."+slug,name:slug})}};
    t.src.actor.createEmbeddedDocuments=async (_,rows)=>effects.push(...rows);
    answers(false,true);
    await t.use(); assert.equal(effects.length,0);
    await act(t); assert.equal(effects.length,1);assert.equal(cards().length,0);
    assert.equal(effects[0].system.duration.expiry,"turn-end");
    assert.match(gmLines(),/Strike only/);
});
test("both diversions and Stifle check the trigger, distance and duration", async () => {
    for (const [id,dc] of [[417,19],[419,17],[469,22]]) {
        const t=setup(id);
        answers(false,true,true);
        await t.use(); t.foe.x=id===469?100:700; await t.use();assert.equal(cards().length,0);
        t.foe.x=0;await t.use();
        const c=cards()[0];
        assert.equal(c.check.dc,dc);
        assert.match(c.plan.resolution.outcomes.failure.manualInstructions[0],/Disrupt/);
        assert.equal(c.plan.resolution.outcomes.failure.effects.length,0);
    }
});
test("Command Zombie uses the higher defender, never redirects the effect, rejects peers", async () => {
    const t=setup(532), z=t.foe.actor, other=tokenOf("controller");
    scene.tokens.push(other); z.traits.add("zombie");
    z.level=t.src.actor.level; answers(true,true,true);
    await t.use(); assert.equal(cards().length,0);
    z.level=1; z.traits.add("mindless");
    await t.use();assert.equal(cards()[0].check.kind,"automatic");
    fresh();
    let rolled;
    z.getStatistic=()=>({mod:4});
    other.actor.getStatistic=()=>({mod:8,roll:async opts=>{rolled=opts;}});
    await act(t,other,t.foe);
    const c=cards()[0];
    assert.equal(c.targets[0].actorUuid,z.uuid);
    assert.deepEqual(c.plan.trigger.immunity.degrees,["success","criticalSuccess"]);
    const m={...posted[0],id:"cmd",getFlag(scope,key){return this.flags[scope][key];}};
    game.messages.set(m.id,m);
    await live.asGM(m,"roll",c.targets[0].id,{});
    assert.equal(rolled.dc.value,22);
    assert.equal(rolled.messageMode,"gm");
    other.actor=tokenOf("other").actor;
    await assert.rejects(live.asGM(m,"roll",c.targets[0].id,{}),/controller changed/);
});
test("Possess Formian needs range and line of effect, and only unwilling creatures roll",async()=>{
    const t=setup(575);
    await t.use(); assert.equal(cards().length,0);
    t.foe.actor.traits.add("formian"); t.foe.x=4100;
    await t.use(); assert.equal(cards().length,0);
    t.foe.x=4000; answers(false,true,true,true,false);
    await t.use(); assert.equal(cards().length,0);
    await t.use(); await t.use();
    assert.deepEqual(cards().map(c=>c.check.kind),["automatic","save"]);
    assert.equal(cards()[1].check.dc,38);
});
test("Remove Memory rolls before ending exactly the jackal's own stare",async()=>{
    const t=setup(594), list=t.foe.actor.itemTypes.effect;
    const order=[];
    t.foe.actor.getStatistic=()=>({roll:async opts=>{order.push(opts.messageMode);return {total:8};}});
    const effect=actor=>({id:actor,slug:"effect-hypnotic-stare",system:{context:{origin:{actor}}},async delete(){order.push("end");list.splice(list.indexOf(this),1);}});
    list.push(effect("someoneElse"));
    answers(true);await t.use();assert.equal(order.length,0);
    list.push(effect(t.src.actor.uuid));await t.use();
    assert.deepEqual(order,["gm","end"]);assert.equal(list.length,1);
    assert.match(gmLines(),/forgets/);assert.deepEqual(posted[0].whisper,["gm"]);
});

test("Core resolves the bomb with no direct hit or doubled damage",async()=>{
    const { resolveSave } = await import("../../pf2e-resolution-core/src/index.js");
    const t=setup(305);
    for (const degree of ["success","failure","criticalFailure"]) {
        const out=await resolveSave(t.plan,{targets:[t.foe.actor],caster:t.src.actor,statistic:()=>({modifier:2})},{roll:()=>({degree})});
        assert.deepEqual(out.gaps,[]);
        const parts=out.changes.flatMap(c=>c.instances??[]);
        assert.deepEqual(out.changes.filter(c=>c.op==="condition").map(c=>[c.slug,c.damage.type,c.damage.amount]),degree==="success"?[]:[["persistent-damage","fire",1]]);
        assert.deepEqual(parts.map(p=>[p.type,p.category,p.amount]),degree==="success"?[]:[["fire","splash",1]]);
    }
});

test("offers require the named action or a vocalization in the swarm's space",async()=>{
    const {setUpReactions}=await import("../scripts/reactions.js");
    setUpReactions({compileItem:item=>compileAbility(item,{actor:item.actor})});
    game.messages.contents=[];
    for (const id of [417,419,469]) {
        const t=setup(id);
        t.src.actor.itemTypes.action=[t.item];
        t.src.actor.system.actions=[];
        t.foe.actor.type="character";
        combat();
        const fire=async (x,name,traits=[])=>{
            fresh(); t.foe.x=x;
            hooks.createChatMessage.at(-1)({id:"provoke",token:t.foe,item:{name,type:"action",system:{traits:{value:traits}}},flags:{pf2e:{origin:{type:"action"}}}});
            await new Promise(r=>setTimeout(r,15));
            return posted.filter(p=>p.flags?.[ID]?.reaction).length;
        };
        assert.equal(await fire(0,"Interact"),0);
        assert.equal(await fire(0,"Communicate from Beyond"),Number(id!==469));
        assert.equal(await fire(0,"Speak",["vocal"]),Number(id===469));
        assert.equal(await fire(100,"Speak",["vocal"]),0);
        assert.equal(await fire(700,"Communicate from Beyond"),0);
    }
});
