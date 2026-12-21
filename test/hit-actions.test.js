import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const ID = "pf2e-automatic-ability-resolution";
const FIX = JSON.parse(fs.readFileSync(new URL("./fixtures/hit.json", import.meta.url)));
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
const message = (data) => ({ id: data.id, ...data, flags: structuredClone(data.flags ?? {}), getFlag(scope, key) { return this.flags[scope]?.[key]; },
    async update(changes) { for (const [path, value] of Object.entries(changes)) { const keys = path.split("."); let at = this; for (const key of keys.slice(0, -1)) at = (at[key] ??= {}); at[keys.at(-1)] = value; } return this; } });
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
    actor.rollOptions = { all: {}, damage: {} };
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

test("Silence binds the victim, Longsword and Fortitude results", async () => {
    const {use,hit,foe,weapon} = setup(207);
    await use();
    await hit(weapon("Whip"));
    assert.equal(cards().length,0);
    await hit(weapon("Longsword"));
    const card = cards()[0];
    assert.equal(card.check.dc,29);
    assert.equal(card.plan.trigger.immunity.duration.value,10);
    assert.equal(card.plan.resolution.outcomes.criticalFailure.noteEffects[0].duration.unit,"minutes");
    await use();
    foe.actor = tokenOf("other").actor;
    await hit(weapon("Longsword"));
    assert.equal(cards().length,1);
});

test("Kneecaps needs size and legs. One native speed effect on a failed save", async () => {
    const {use,hit,foe,weapon} = setup(256);
    foe.actor.size = "sm";
    assert.ok(!await use());
    foe.actor.size = "med";
    asked.answer = false;
    assert.ok(!await use());
    asked.answer = true;
    await use();
    assert.match(gmLines(),/\+2 circumstance.*1d8/);
    await hit(weapon("Warhammer"));
    assert.equal(cards()[0].check.dc,22);
    assert.equal(cards()[0].plan.resolution.outcomes.failure.nativeEffects.length,1);
});

test("Execution requires paralysis, promotes only a hit and increments existing doomed", async () => {
    const {use,hit,foe,weapon} = setup(462);
    assert.ok(!await use());
    foe.actor.hasCondition = s => s === "paralyzed";
    await use();
    await hit(weapon("Blade"),"failure");
    assert.equal(cards().length,0);
    await use();
    await hit(weapon("Throwing Blade",true));
    assert.equal(cards().length,0);
    await hit(weapon("Blade"));
    assert.match(gmLines(),/makes this hit critical/);
    const card = cards()[0];
    assert.equal(card.check.dc,36);
    const prior = {active:true,slug:"doomed",value:2};
    foe.actor.itemTypes.condition.push(prior);
    game.pf2e = {ConditionManager:{updateConditionValue:async (_, actor, value) => prior.value = value}};
    await live.applyChange({op:"condition",slug:"doomed",value:1,target:card.targets[0].id},card);
    assert.equal(prior.value,3);
});

test("Pinning Throw uses replacement damage and gates the Escape condition", async () => {
    for (const mode of ["open","solid","incorporeal"]) {
        const {use,hit,foe,weapon} = setup(468);
        asked.answer = mode !== "open";
        if (mode === "incorporeal") foe.actor.traits.add(mode);
        await use();
        await hit(weapon("Javelin",true),"criticalSuccess");
        assert.equal(cards().length,mode === "solid" ? 2 : 1);
        assert.match(JSON.stringify(cards()[0].plan),/3d6\+22/);
        if (mode === "solid") assert.equal(cards()[1].plan.resolution.outcomes.success.effects[0].duration.escape.dc,33);
    }
});

test("Tormenting Shot uses the native frightened predicate and releases on damage", async () => {
    const {plan,use,hit,src,foe,weapon} = setup(303);
    const shot = weapon("Hex Blaster",true);
    const active = () => !!src.actor.rollOptions.damage[plan.hitToggle.option];
    await use();
    await hit(weapon("Reinforced Stock"));
    assert.equal(active(),false);
    await hit(shot);
    assert.ok(active());
    await live.toggleAfterDamage({actor:src.actor,token:src,flags:{pf2e:{context:{type:"damage-roll",target:{token:foe.uuid}},origin:{uuid:shot.uuid}}}});
    assert.equal(active(),false);
    assert.equal(cards().length,0);
});

test("Gulp needs Fangs and an action. Automatic and grabbed paths differ", async () => {
    const {use,hit,foe,weapon} = setup(130);
    await use();
    await hit(weapon("Bat Fangs"));
    assert.equal(asked.length,0);
    asked.answer = false;
    await hit(weapon("Fangs"));
    assert.equal(cards().length,0);
    asked.answer = true;
    foe.actor.hasCondition = s => s === "paralyzed";
    await use();
    await hit(weapon("Fangs"));
    assert.equal(cards()[0].plan.resolution.check.roll,"automatic");
    foe.actor.hasCondition = s => s === "grabbed";
    const dialog = foundry.applications.api.DialogV2;
    const confirm = dialog.confirm;
    dialog.confirm = async ({content}) => content.includes("action left");
    await use();
    await hit(weapon("Fangs"));
    dialog.confirm = confirm;
    const card = cards()[1];
    assert.equal(card.check.statistic,"athletics");
    assert.equal(card.plan.gulpBonus,2);
    users[0].isSelf = true;
    game.pf2e = {Modifier: class { constructor(data) { Object.assign(this,data); } }};
    const caster = scene.tokens[0].actor;
    caster.getStatistic = () => ({roll: data => data});
    const msg = message(posted.find(data => data.flags?.[ID]?.card === card));
    const roll = () => live.asGM(msg, "roll", card.targets[0].id);
    assert.equal((await roll()).modifiers[0].modifier,2);
    caster.rollOptions.all["gluttonous-gulp"] = true;
    assert.equal((await roll()).modifiers,undefined);
});

test("Punish needs a prepared unarmed attack", async () => {
    const {use,hit,src,weapon} = setup(103);
    assert.ok(!await use());
    const fist = weapon("Fist",false,["unarmed"]);
    src.actor.system.actions = [{item:fist}];
    await use();
    await hit(weapon("Dagger"));
    assert.equal(cards().length,0);
    await hit(fist);
    assert.equal(cards()[0].check.dc,41);
    assert.equal(cards()[0].plan.resolution.outcomes.criticalFailure.effects[0].value,4);
});

test("Punish reaction hook offers only for failed checks in prepared reach", async () => {
    const {src,foe,item,plan,weapon} = setup(103);
    src.actor.itemTypes.action = [item];
    src.actor.system.actions = [];
    game.messages.contents = [];
    game.combats = [{ id:"c", scene, started:true, round:1, turn:0, combatants:scene.tokens.map(t => ({tokenId:t.id})), turns:[] }];
    const {setUpReactions} = await import("../scripts/reactions.js");
    setUpReactions({compileItem: () => plan});
    const fire = async (type,outcome = "failure") => {
        fresh();
        hooks.createChatMessage.at(-1)({token:foe,flags:{pf2e:{context:{type,outcome}}}});
        await new Promise(resolve => setTimeout(resolve,10));
        return posted.length;
    };
    assert.equal(await fire("skill-check"),0);
    src.actor.system.actions = [{item:weapon("Fist",false,["unarmed"])}];
    assert.equal(await fire("saving-throw","success"),0);
    assert.equal(await fire("flat-check"),0);
    assert.equal(await fire("skill-check"),1);
    assert.equal(await fire("saving-throw","criticalFailure"),1);
    foe.x = 300;
    assert.equal(await fire("skill-check"),0);
});

test("Native damage uses the struck token and a single scoped option. Execution promotes only hits", async () => {
    for (const [id,name,option] of [[256,"Warhammer","smash-kneecaps"],[130,"Fangs","gluttonous-gulp"],[462,"Blade",null]]) {
        const {src,foe,item,weapon,use,hit} = setup(id);
        const w = weapon(name,id === 303);
        const rolls = [];
        src.actor.items.push(item);
        src.actor.system.actions = [{item:w,damage: args => rolls.push(["damage",args]),critical: args => rolls.push(["critical",args])}];
        foe.actor.hasCondition = () => true;
        foe.object = {...foe, document:foe};
        await use();
        await hit(w,"failure");
        assert.equal(rolls.length,0);
        await use();
        await hit(w);
        assert.equal(rolls.length,1);
        assert.equal(rolls[0][0],id === 462 ? "critical" : "damage");
        assert.equal(rolls[0][1].target.document,foe);
        assert.deepEqual(rolls[0][1].options,option ? [option] : []);
        assert.deepEqual(src.actor.rollOptions,{all:{},damage:{}});
    }
});

// (Live e7, 12-20: a prepared item's rule selectors are arrays — Tormenting Shot read from a world actor too.)
test("prepared rules: Tormenting Shot's selectors as arrays still read", async () => {
    const { compileAbility } = await import("../src/compiler/index.js");
    const f = JSON.parse(fs.readFileSync(new URL("./fixtures/hit.json", import.meta.url)))["303"];
    const item = structuredClone(f.item);
    item.system.rules = item.system.rules.map((rule) => (rule.selector ? { ...rule, selector: [rule.selector].flat() } : rule));
    assert.equal(compileAbility(item, { actor: { items: f.others }, pack: f.pack })?.hitAction, "torment");
});
