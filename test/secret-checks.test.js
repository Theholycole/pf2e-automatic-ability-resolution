import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { compileAbility } from "../src/compiler/index.js";
import { playAbility } from "../scripts/live.js";

const fixtures = JSON.parse(fs.readFileSync(new URL("./fixtures/secret.json", import.meta.url)));
let sequence = 0;
function setup(id) {
    const rolls = [], messages = [], warnings = [], answers = [], docs = new Map();
    function make(name) {
        const actor = {
            uuid: "Actor." + ++sequence, name, isOfType: type => type === "creature",
            system: { attributes: { hp: { value: 14 } } }, stats: { will: 20, performance: 26, deception: 30 },
            conditions: [], hasCondition(slug) { return this.conditions.includes(slug); },
            async increaseCondition(slug) { this.conditions.push(slug); },
            getStatistic(slug) {
                return { dc: { value: this.stats[slug] }, roll: async params => {
                    rolls.push({ name, slug, ...params });
                    return this.cancel ? null : { total: 25, dice: [{ total: 12 }] };
                } };
            },
            getFlag() { return this.flag; }, async setFlag(module, key, entry) { this.flag = entry; }
        };
        const token = { uuid: "Scene.x.Token." + name, name, actor };
        docs.set(token.uuid, token);
        return token;
    }
    const source = make("source"), a = make("A"), b = make("B"), actor = source.actor;
    const item = { ...fixtures[id], actor };
    const user = { id: "gm", isGM: true, isSelf: true };
    Object.assign(globalThis, {
        game: { user, users: { activeGM: user }, time: { worldTime: 0 } },
        ui: { notifications: { warn: text => warnings.push(text) } },
        fromUuid: async uuid => docs.get(uuid),
        ChatMessage: { getWhisperRecipients: role => role === "GM" ? [user] : [], create: async data => messages.push(data) },
        foundry: { applications: { api: { DialogV2: { confirm: async () => answers.shift() } } } }
    });
    const use = (...targets) => playAbility(item, compileAbility(item), source, targets);
    const privateOnly = () => {
        for (const row of rolls) assert.deepEqual([row.messageMode, row.rollMode], ["gm", "gmroll"]);
        for (const m of messages) assert.deepEqual(m.whisper, ["gm"]);
    };
    return { actor, a, b, use, rolls, messages, warnings, answers, docs, privateOnly };
}

test("Secret readers need the printed checks and take the DCs independently", () => {
    assert.deepEqual(Object.values(fixtures).map(i => compileAbility(i).kind), ["mimic", "dramatic", "feign", "feign", "size-up"]);
    const copy = structuredClone(fixtures[394]);
    copy.system.description.value = copy.system.description.value.replace("medicine|dc:18", "medicine|dc:21");
    assert.deepEqual([compileAbility(copy).seek, compileAbility(copy).medicine], [18, 21]);
    copy.system.description.value = copy.system.description.value.split(" or @Check")[0];
    assert.notEqual(compileAbility(copy)?.builtin, "secret-check");
});

test("Sound Mimicry rolls once for several Will DCs and never doubles a native bonus", async () => {
    const c = setup(324);
    c.b.actor.stats.will = 31;
    c.answers.push(true, false, false);
    c.actor.rollOptions = { all: { "sound-mimicry": true } };
    await c.use(c.a, c.b);
    assert.equal(c.rolls.length, 1);
    assert.deepEqual(c.rolls[0].extraRollOptions, ["sound-mimicry"]);
    assert.equal(c.rolls[0].modifiers, undefined);
    assert.match(c.messages[0].content, /A — success.*B — failure/);
    await c.use(c.a);
    assert.equal(c.rolls.length, 1);
    c.actor.rollOptions = {};
    await c.use(c.a);
    assert.equal(c.rolls[1].extraRollOptions, undefined);
    c.privateOnly();
});

test("Dramatic Death falls prone even with no observers. Only selected observers Seek", async () => {
    const c = setup(349);
    await c.use();
    assert.equal(c.rolls.length, 0);
    await c.use(c.a, c.b);
    assert.deepEqual(c.actor.conditions, ["prone"]);
    assert.deepEqual(c.rolls.map(r => [r.name,r.action,r.slug,r.dc.value]), [["A","seek","perception",26],["B","seek","perception",26]]);
    c.privateOnly();
});

test("Feign Death uses one choice per observer below the HP threshold", async () => {
    for (const id of [394,395]) {
        const c = setup(id);
        c.actor.system.attributes.hp.value = 15;
        await c.use(c.a);
        assert.deepEqual(c.actor.conditions, []);
        c.actor.system.attributes.hp.value--;
        c.answers.push(true, false, null);
        await c.use(c.a, c.b);
        await c.use(c.a);
        assert.deepEqual(c.actor.conditions, ["off-guard"]);
        const dc = id === 394 ? 18 : 16;
        assert.deepEqual(c.rolls.map(r => [r.name,r.slug,r.dc.value]), [["A","perception",dc],["B","medicine",dc]]);
        c.privateOnly();
    }
});

test("Size Up takes the higher DC, spends on failure, and blocks linked twins until a day passes", async () => {
    const c = setup(564);
    c.answers.push(true, true, true);
    const twin = { ...c.a, uuid: "Scene.x.Token.twin" };
    c.docs.set(twin.uuid, twin);
    await Promise.all([c.use(c.a), c.use(twin)]);
    assert.equal(c.rolls.length, 1);
    c.b.actor.stats.will = 35;
    await c.use(c.b);
    game.time.worldTime = 86400;
    c.a.actor.stats.deception = 15;
    await c.use(c.a);
    assert.deepEqual(c.rolls.map(r => r.dc.value), [30,35,20]);
    assert.match(c.messages[2].content, /notable detail/);
    c.privateOnly();
});

test("Size Up cancels safely, rechecks identity and remembers a vetoed flag on this GM", async () => {
    const c = setup(564);
    c.answers.push(false, true, true, true);
    await c.use(c.a,c.b);
    await c.use(c.a);
    c.docs.set(c.a.uuid, c.b);
    await c.use(c.a);
    assert.equal(c.rolls.length, 0);
    c.actor.cancel = true;
    await c.use(c.b);
    assert.equal(c.actor.flag, undefined);
    c.actor.cancel = false;
    c.actor.setFlag = async () => null;
    await c.use(c.b);
    await c.use(c.b);
    assert.equal(c.rolls.length, 2);
    assert.match(c.warnings.at(-2), /reload/);
    assert.match(c.warnings.at(-1), /already/);
    c.privateOnly();
});
