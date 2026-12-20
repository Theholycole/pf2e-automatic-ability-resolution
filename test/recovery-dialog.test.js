// (Recheck 19) Self-healing with private words: the GM's confirm shows the whole printed text (limits included), escaped; no → nothing rolled.
import test from "node:test";
import assert from "node:assert/strict";

const posted = [];
const asked = [];
const users = [{ id: "gm", isGM: true }];
Object.assign(globalThis, {
    Hooks: { on() {}, callAll() {} },
    ui: { notifications: { error() {}, warn() {} } },
    game: { user: users[0], users: Object.assign(users, { activeGM: users[0] }), modules: { get: () => null }, messages: new Map() },
    document: { getElementById: () => true, querySelectorAll: () => [] },
    ChatMessage: { getWhisperRecipients: () => users, getSpeaker: () => ({ alias: "Riftweasel" }), create: async (data) => { posted.push(data); return { id: `m${posted.length}`, ...data }; } },
    foundry: { applications: { api: { DialogV2: { confirm: async (options) => { asked.push(options.content); return false; } } } } },
    fromUuidSync: () => null,
    fromUuid: async () => null
});
const live = await import("../scripts/live.js");

test("Carrion Eater: the confirm carries the whole printed text, escaped, and a no rolls nothing", async () => {
    const text = "The riftweasel consumes flesh from an adjacent dead creature and regains 10d6 Hit Points. It can regain Hit Points from any given <corpse> only once.";
    const plan = { confirmRequires: true, privateWords: true, requires: "The riftweasel consumes flesh from an adjacent dead creature and regains 10d6 Hit Points", gmText: text, targeting: { target: "self" }, resolution: { kind: "healing", native: { healing: { components: [{ formula: "10d6" }] } } } };
    const actor = { uuid: "Actor.rw", name: "Riftweasel", system: { attributes: { hp: { value: 5, max: 100 } } } };
    const result = await live.healSelf({ name: "Carrion Eater", actor }, plan, null);
    assert.equal(result, null);
    assert.match(asked[0], /any given/);
    assert.match(asked[0], /&lt;corpse&gt;/);
    assert.match(asked[0], /Can it do this now\?/);
    assert.equal(actor.system.attributes.hp.value, 5);
    assert.ok(posted.every((data) => !data.rolls?.length));
});
