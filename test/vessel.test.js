import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { compileAbility } from "../src/compiler/index.js";
import { playAbility } from "../scripts/live.js";
import { vesselDC } from "../scripts/vessel.js";

const fixtures = JSON.parse(fs.readFileSync(new URL("./fixtures/vessel.json", import.meta.url)));
function setup(id) {
    const { item: data, size, pack } = fixtures[id];
    const docs = new Map(), rolls = [], messages = [], warnings = [], prompts = [];
    const scene = { uuid: "Scene.a", grid: { size: 50, distance: 5 } };
    function token(name, type, size, x) {
        const actor = { type, uuid: "Actor." + name, isOfType: kind => kind === "creature" && type === "npc",
            system: { traits: { size: { value: size } }, details: { speed: "swim 20 feet (wind)", pilotingCheck: "Sailing Lore DC 49" } } };
        const t = { uuid: scene.uuid + ".Token." + name, name, parent: scene, level: "water", x, y: 0, width: 1, height: 1, actor };
        docs.set(t.uuid, t);
        return t;
    }
    const source = token("source", "npc", size, 0), boat = token("boat","vehicle",size,50), pilot = token("pilot","npc","med",50);
    const item = { ...data, actor: source.actor };
    const plan = compileAbility(item, { actor: source.actor, pack });
    const fields = { pilotDC: {value:""}, unpiloted:{checked:true}, aquatic:{checked:false}, attackNumber:{value:"2"} };
    const control = { total: 45 };
    source.actor.getStatistic = slug => slug === "athletics" ? { roll: async opts => {
        rolls.push(opts);
        return control.cancelRoll ? null : { total:control.total, options:{degreeOfSuccess:control.degree}, dice:[{total:10}] };
    } } : null;
    pilot.actor.getStatistic = slug => slug === "sailing-lore" ? { dc:{value:control.lore ?? 32} } : null;
    const gm = { isGM:true, id:"g", isSelf:true };
    Object.assign(globalThis, {
        game:{ user:gm, users:{activeGM:gm} },
        fromUuid: async uuid => docs.get(uuid),
        ui:{notifications:{warn: text => warnings.push(text)}},
        ChatMessage:{getWhisperRecipients: role => role === "GM" ? [gm] : [], create:async m => messages.push(m)},
        foundry:{applications:{api:{DialogV2:{prompt:async data => {
            prompts.push(data.content);
            control.onPrompt?.();
            if (control.cancel) return null;
            return data.ok.callback(null,{form:{elements:fields}});
        }}}}}
    });
    const use = (...targets) => playAbility(item, plan, source, targets);
    return { source, boat, pilot, plan, fields, rolls, messages, prompts, warnings, docs, control, use };
}

test("Capsize reads all ten pack entries, including the prose DC and both reductions", async () => {
    for (const [id,base] of [[188,43],[220,35],[259,33],[271,35],[287,40],[325,35],[334,35],[336,30],[343,30],[563,25]]) {
        const c = setup(id);
        assert.equal(c.plan.builtin,"capsize");
        assert.equal(c.plan.base,base);
        assert.equal(c.plan.step,id === 287 ? 10 : id === 563 ? 0 : 5);
        await c.use(c.boat);
        assert.equal(c.rolls[0].dc.value,base);
        assert.equal(c.rolls[0].attackNumber,c.plan.traits.includes("attack") ? 2 : undefined);
        assert.equal(c.rolls[0].messageMode,"gm");
        assert.deepEqual(c.messages[0].whisper,["g"]);
    }
    const altered = structuredClone(fixtures[334].item);
    altered.system.description.value = altered.system.description.value.replace("DC of 35","DC of 37");
    assert.notEqual(compileAbility(altered)?.builtin,"capsize");
});

test("Only the base scales. A pilot can raise it and the vehicle's own piloting DC never enters it", async () => {
    const c = setup(287);
    c.boat.actor.system.traits.size.value = "huge";
    assert.deepEqual(vesselDC(c.plan,c.source.actor,c.boat.actor,32),{adjusted:30,value:32});
    c.fields.pilotDC.value = "32";
    c.fields.unpiloted.checked = false;
    await c.use(c.pilot,c.boat);
    assert.match(c.prompts[0],/value="32"/);
    assert.equal(c.rolls[0].dc.value,32);
    c.fields.pilotDC.value = "22";
    await c.use(c.boat);
    assert.equal(c.rolls[1].dc.value,30);
    const ordinary = setup(343);
    ordinary.boat.actor.system.traits.size.value = "med";
    await ordinary.use(ordinary.boat);
    assert.equal(ordinary.rolls[0].dc.value,20);
});

test("Cunning Capsize works aboard or beside a Medium or smaller vessel with no size discount", async () => {
    const c = setup(563);
    for (const size of ["med","sm","tiny","lg"]) {
        c.boat.actor.system.traits.size.value = size;
        c.boat.x = 0;
        await c.use(c.boat);
    }
    assert.deepEqual(c.rolls.map(r => r.dc.value),[25,25,25]);
    assert.match(c.warnings[0],/Medium/);
});

test("A vehicle's footprint and physical scene govern adjacency. No invalid target rolls", async () => {
    const c = setup(336);
    await c.use();
    await c.use(c.pilot);
    for (const change of [{x:0},{x:100},{level:"upper"},{elevation:15},{parent:{uuid:"Scene.b"}}]) {
        await c.use({...c.boat,...change});
    }
    c.boat.actor.system.traits.size.value = "grg";
    await c.use(c.boat);
    c.boat.actor.system.traits.size.value = "lg";
    c.boat.actor.system.details.speed = "fly 50 feet";
    await c.use(c.boat);
    assert.equal(c.prompts.length,0);
    c.boat.actor.system.details.speed = "swim 20 feet";
    c.boat.x = -200;
    c.boat.width = 4;
    await c.use({document:c.boat});
    assert.equal(c.rolls.length,1);
});

test("No silent pilot default, cancelled dialog or stale actor rolls", async () => {
    const c = setup(188);
    c.fields.unpiloted.checked = false;
    for (const value of ["","abc","-1","1.5"]) {
        c.fields.pilotDC.value = value;
        await c.use(c.boat);
    }
    c.fields.pilotDC.value = "25";
    c.control.cancel = true;
    await c.use(c.boat);
    c.control.cancel = false;
    c.control.onPrompt = () => c.control.lore = 50;
    await c.use(c.boat,c.pilot);
    c.control.onPrompt = () => c.boat.x = 500;
    await c.use(c.boat);
    c.boat.x = 50;
    c.control.onPrompt = () => c.docs.set(c.boat.uuid,c.pilot);
    await c.use(c.boat);
    assert.equal(c.rolls.length,0);
});

test("Unknown water status needs confirmation. PF2e's adjusted degree wins, and a cancelled roll has no result", async () => {
    const c = setup(325);
    c.boat.actor.system.details.speed = "";
    await c.use(c.boat);
    assert.equal(c.rolls.length,0);
    c.fields.aquatic.checked = true;
    c.control.cancelRoll = true;
    await c.use(c.boat);
    assert.equal(c.messages.length,0);
    c.control.cancelRoll = false;
    c.control.degree = 1;
    await c.use(c.boat);
    assert.match(c.messages[0].content,/upright/);
    c.control.degree = 2;
    await c.use(c.boat);
    assert.match(c.messages[1].content,/capsizes/);
});

test("Sailing Lore on a vehicle is only a hint for a missing swim speed, never automatic eligibility", async () => {
    for (const speed of ["30 feet (rowed)", "wim 40 feet (magical)"]) {
        const c = setup(188);
        c.boat.actor.system.details.speed = speed;
        await c.use(c.boat);
        assert.equal(c.rolls.length,0);
        assert.match(c.prompts[0],/This vehicle is aquatic/);
        c.fields.aquatic.checked = true;
        await c.use(c.boat);
        assert.equal(c.rolls[0].dc.value,43);
    }
});
