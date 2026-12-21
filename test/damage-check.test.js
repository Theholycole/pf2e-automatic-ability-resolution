import test from "node:test";
import assert from "node:assert/strict";
const { compileAbility, compileBasicActions } = await import("../src/compiler/index.js");
const BASIC = compileBasicActions((await (await import("../tools/leveldb.mjs")).readDocuments(`${process.env.HOME}/.local/share/FoundryVTT/Data/systems/pf2e/packs/actions`)).filter((doc) => doc.collection === "items"));
import fs from "node:fs";

const ID = "pf2e-automatic-ability-resolution";
const FIX = JSON.parse(fs.readFileSync(new URL("./fixtures/damage-check.json", import.meta.url)));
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
test("damage is required, resistance and misses give nothing, wrong target and wrong weapon cannot redirect", async () => {
    for (const mode of ["hit","miss","resisted","wrong","swap","ranged"]) {
        const { use, foe, weapon, hit } = setup(139);
        const w = weapon(mode === "wrong" ? "Scythe Handle" : "Scythe", mode === "ranged");
        await use();
        if (mode === "swap") foe.actor = tokenOf("other").actor;
        await hit(w, mode === "miss" ? "failure" : "criticalSuccess");
        assert.equal(cards().length,0);
        await damage(w,foe,mode === "resisted" ? 0 : 3);
        assert.equal(cards().length,Number(mode === "hit"),mode);
        if (mode === "hit") {
            const row = cards()[0].plan.resolution.outcomes.success;
            assert.equal(row.damage.formulas[0].formula,"3d6[persistent,bleed]");
            assert.equal(row.effects[0].slug,"doomed");
        }
    }
});
test("Harvest Flesh requires the right type and no sheet die", async () => {
    for (const mode of ["animal","humanoid","construct","switch"]) {
        const { src, foe, use, hit, weapon } = setup(197);
        foe.actor.traits.add(mode === "switch" ? "animal" : mode);
        src.actor.rollOptions.all["harvest-flesh"] = mode === "switch";
        const w = weapon("Mandibles");
        await use(); await hit(w); await damage(w,foe);
        assert.equal(cards().length, Number(["animal","humanoid"].includes(mode)),mode);
    }
});
test("Dirty Bomb confirms direct damage and scopes both penalties to the chemist", async () => {
    for (const mode of ["hit","splash","bow"]) {
        const { src, foe, use, hit, weapon } = setup(112);
        src.actor.signature = "chemist";
        const w = weapon("Flask",true,mode === "bow" ? [] : ["bomb"]);
        await use(); await hit(w); asked.answer = mode !== "splash"; await damage(w,foe);
        assert.equal(cards().length,Number(mode === "hit"),mode);
        if (mode !== "hit") continue;
        const { check, outcomes } = cards()[0].plan.resolution;
        assert.equal(check.against.value,27);
        for (const [row,n] of [[outcomes.failure,2],[outcomes.criticalFailure,3]]) {
            assert.equal(row.effects[0].duration.valueRoll,"1d6");
            assert.equal(row.effects[0].value,n);
            assert.equal(row.noteEffects[0].rules[0].value,-n);
            assert.deepEqual(row.noteEffects[0].rules[0].predicate,["crude-bomb","origin:signature:chemist"]);
        }
    }
});
test("Fracturing Smash asks for a skeleton only after damage", async () => {
    for (const yes of [true,false]) {
        const { use, hit, weapon, foe } = setup(147);
        const tail = weapon("Tail");
        await use(); assert.match(gmLines(),/Hardness/); await hit(tail);
        assert.equal(asked.length,0);
        asked.answer = yes; await damage(tail,foe);
        assert.equal(cards().length,Number(yes));
        if (yes) assert.equal(cards()[0].plan.resolution.outcomes.criticalFailure.effects[0].value,2);
    }
});
test("Brutally Disarm keeps Disarm outcomes and uses the chosen weapon type only on success", async () => {
    const { use, foe } = setup(175);
    foundry.applications.api.DialogV2.prompt = async () => "piercing";
    foe.x = 500;
    await use(); assert.equal(cards().length,0);
    foe.x = 100; await use();
    const { success, criticalSuccess, criticalFailure } = cards()[0].plan.resolution.outcomes;
    assert.equal(success.effects[0].what,"weaken");
    assert.equal(criticalSuccess.effects[0].what,"drop");
    assert.equal(success.damage.formulas[0].formula,"13[piercing]");
    assert.equal(criticalFailure.effects[0].recipient,"self");
});
test("Snag on both NPCs and Painful Wound on every degree", async () => {
    for (const id of [225,235]) {
        const { use } = setup(id);
        foundry.applications.api.DialogV2.confirm = async ({content}) => !content.includes("cloak");
        await use();
        const { check, outcomes } = cards()[0].plan.resolution;
        assert.equal(check.statistic,"tailoring-lore");
        assert.equal(check.bonus.value,-2);
        assert.equal(outcomes.success.noteEffects[0].rules[1].value,-10);
        assert.equal(outcomes.criticalFailure.effects[0].recipient,"self");
    }
    const { plan } = setup(121);
    assert.deepEqual(Object.values(plan.resolution.outcomes).map(r=>r.effects[0].value),[1,1,2,2]);
});

test("native Disarm adjustment and Tailoring Lore circumstance penalty reach the roller", async () => {
    for (const id of [175,225]) {
        const { use, src } = setup(id);
        let args;
        game.pf2e = { Modifier: class { constructor(fields) { Object.assign(this, fields); } } };
        foundry.applications.api.DialogV2.confirm = async ({content}) => !content.includes("cloak");
        foundry.applications.api.DialogV2.prompt = async () => "slashing";
        src.actor.getStatistic = slug => ({ roll: async opts => { args = {slug,...opts}; } });
        await use();
        const message = { id: "roll"+id, getFlag(scope,key) { return this.flags[scope]?.[key]; }, ...posted.find(m=>m.flags?.[ID]?.card) };
        game.messages.set(message.id,message);
        await live.asGM(message,"roll",cards()[0].targets[0].id,{});
        assert.equal(args.dc.value,25);
        if (id === 175) assert.deepEqual(args.extraRollOptions, ["action:disarm","brutally-disarm"]);
        else {
            assert.equal(args.slug,"tailoring-lore");
            assert.equal(args.modifiers[0].modifier,-2);
        }
    }
});

const { setUpReactions } = await import("../scripts/reactions.js");
setUpReactions({ compileItem: item => compileAbility(item,{ actor:item.actor }) });
game.messages.contents = [];

test("reaction hooks offer Painful Wound once on melee HP loss and Snag on adjacent triggers only", async () => {
    const fire = async (token, context, flags = {}) => {
        posted.length = 0;
        hooks.createChatMessage.at(-1)({ id: "attack", token, flags: { pf2e: { context, ...flags } } });
        await new Promise(r=>setTimeout(r,15));
        return posted.length;
    };
    for (const id of [121,235]) {
        const { src, foe, item } = setup(id);
        src.actor.itemTypes.action = [item];
        src.actor.system.actions = [];
        foe.actor.type = "character";
        foe.disposition = 1;
        game.combats = [{ scene, started:true, id:"c", round:1, turn:0, combatants:scene.tokens.map(t=>({tokenId:t.id})), turns:[] }];
        if (id === 121) {
            const origin = { uuid:"Actor.a.Item.weapon",type:"melee" };
            const loss = value => fire(foe,{type:"damage-taken"},{origin,appliedDamage:{uuid:foe.actor.uuid,updates:[{path:"system.attributes.hp.value",value}]}});
            for (const [mode,amount,expected] of [["ranged",3,0],["melee",0,0],["melee",3,1]]) {
                assert.equal(await fire(src,{type:"attack-roll",outcome:"success",options:["item:"+mode],target:{token:foe.uuid}}, {origin}),0);
                assert.equal(await loss(amount),expected);
                assert.equal(await loss(3),0);
            }
        } else {
            for (const x of [100,500]) {
                foe.x = x;
                assert.equal(await fire(foe,{type:"skill-check",traits:["manipulate"]}),Number(x===100));
                assert.equal(await fire(foe,{type:"attack-roll",options:["item:ranged"]}),Number(x===100));
            }
        }
    }
});

test("Snag follows the target's initiative on the acting scene and ignores Steps and blinks", async () => {
    const { src, foe, item, use } = setup(235);
    src.actor.itemTypes.action = [item];
    src.actor.system.actions = [];
    foe.actor.type = "character";
    foe.disposition = 1;
    const turns = [{token:src,tokenId:src.id,actor:src.actor,initiative:22},{token:foe,tokenId:foe.id,actor:foe.actor,initiative:18}];
    game.combats = [{ scene, started:true, id:"own", round:1, turn:0, combatant:turns[0], combatants:turns, turns }];
    game.combat = { started:true, id:"away", combatant:{initiative:44},turns:[] };
    const effects = foe.actor.itemTypes.effect;
    foe.actor.createEmbeddedDocuments = async (_, [data]) => {
        effects.push({ ...data, id:"snag", async update(patch) { this.system.start.initiative = patch["system.start.initiative"]; } });
        return effects;
    };
    foundry.applications.api.DialogV2.confirm = async () => true;
    await use();
    const card = cards()[0];
    const note = card.plan.resolution.outcomes.success.noteEffects[0];
    await live.applyChange({op:"effect",effect:{kind:"note",note},target:card.targets[0].id},card);
    assert.equal(effects[0].system.start.initiative,18);
    assert.equal(effects[0].system.duration.value,0);
    assert.deepEqual(effects[0].system.rules.map(r=>r.key),["GrantItem","FlatModifier"]);
    foe.x = 200;
    for (const action of ["step","blink","displace","walk"]) {
        fresh();
        hooks.moveToken.at(-1)(foe,{origin:{x:100,y:0},passed:{waypoints:[{x:200,y:0,action:action==="step"?"walk":action}]}},{[ID]:{step:action==="step"}});
        await new Promise(r=>setTimeout(r,15));
        assert.equal(posted.length,Number(action==="walk"),action);
    }
});
