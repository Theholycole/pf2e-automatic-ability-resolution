// (2026-12-20, Astra's recheck 7, from its pilot.mjs) Medic! and Luminous Pattern at the table: one adjacent creature, checked again at
// Apply; a second open card refused once the first's immunity is on; no immunity without Hit Points gained; everyone in the emanation.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const ID = "pf2e-automatic-ability-resolution";
const posted = [];
const gm = { id: "gm", isGM: true, isSelf: true };
const users = Object.assign([gm], { activeGM: gm });
const warned = [];
Object.assign(globalThis, {
    Hooks: { on() {}, callAll() {} },
    ui: { notifications: { error() {}, warn: (text) => warned.push(text) } },
    game: { user: gm, users, modules: { get: () => null }, messages: new Map(), time: { worldTime: 100 } },
    document: { getElementById: () => true, querySelectorAll: () => [] },
    ChatMessage: { getSpeaker: ({ actor }) => ({ alias: actor?.name }), getWhisperRecipients: () => [gm] },
    fromUuidSync: () => null
});
ChatMessage.create = async (data) => { const m = { id: `m${posted.length}`, ...data, getFlag(id, k) { return this.flags[id][k]; }, async update(d) { if (d[`flags.${ID}.card`]) this.flags[ID].card = d[`flags.${ID}.card`]; return this; } }; posted.push(m); game.messages.set(m.id, m); return m; };
globalThis.Roll = class { async evaluate() { return { total: 30 }; } };
globalThis.foundry = { utils: { deepClone: structuredClone } };
const live = await import("../scripts/live.js");
const { compileAbility } = await import("../src/compiler/index.js");
const { resolveSave } = await import("../../pf2e-resolution-core/src/families/save.js");
game.modules.get = () => ({ api: { registry: { resolve: resolveSave } } });
const texts = JSON.parse(fs.readFileSync(new URL("./fixtures/multi-save.json", import.meta.url)));
const build = (id) => { const t = texts[id]; return compileAbility({ type: "action", name: t.name, system: { slug: null, actionType: { value: t.type }, actions: { value: t.actions }, traits: { value: t.traits }, description: { value: t.html } } }); };
const scene = { uuid: "Scene.test", grid: { size: 100, distance: 5 } };
function token(name, x) {
    const hp = { value: 1, max: 50 }; const effect = [];
    const actor = { uuid: `Actor.${name}`, name, isOfType: () => true, system: { attributes: { hp } }, itemTypes: { condition: [], effect }, statuses: new Set(), async update(p) { hp.value = p["system.attributes.hp.value"]; }, async createEmbeddedDocuments(_, es) { effect.push(...es); return es; } };
    return { id: name, uuid: `Token.${name}`, name, parent: scene, x, y: 0, width: 1, height: 1, elevation: 0, actor };
}
const src = token("Guardian", 0), ally = token("Ally", 100), far = token("Far", 1200);
scene.tokens = [src, ally, far];
globalThis.canvas = { scene };
globalThis.fromUuid = async (u) => [...scene.tokens, ...scene.tokens.map((t) => t.actor)].find((t) => t.uuid === u);
const play = (id, targets) => live.playAbility({ name: texts[id].name, actor: src.actor, uuid: null, system: { description: { value: texts[id].html } } }, build(id), src, targets);
const reset = () => { ally.x = 100; ally.actor.system.attributes.hp.value = 1; ally.actor.itemTypes.effect.length = 0; };

test("Luminous Pattern: everyone within 20 feet, not the GM's targets", async () => {
    reset(); const count = posted.length;
    await play(530, [far]);
    assert.deepEqual(posted[count].flags[ID].card.targets.map((t) => t.name), ["Ally"]);
});

test("Medic!: two targets or a far one refused; one that moves away before Apply isn't healed", async () => {
    reset(); const count = posted.length;
    await play(228, [ally, far]);
    await play(228, [far]);
    assert.equal(posted.length, count);
    await play(228, [ally]);
    ally.x = 1200;
    await live.asGM(posted[count], "apply");
    assert.equal(ally.actor.system.attributes.hp.value, 1);
    assert.equal(ally.actor.itemTypes.effect.length, 0);
    await assert.rejects(live.asGM(posted[count], "targets", null, { targetUuids: ["Token.Far"] }));
});

test("Medic!: a second open card finds the first's immunity; at full Hit Points no immunity is granted", async () => {
    reset(); const count = posted.length;
    await play(228, [ally]); await play(228, [ally]);
    await Promise.all([live.asGM(posted[count], "apply"), live.asGM(posted[count + 1], "apply")]);
    assert.equal(ally.actor.system.attributes.hp.value, 31);
    assert.equal(ally.actor.itemTypes.effect.length, 1);
    reset(); ally.actor.system.attributes.hp.value = 50; const next = posted.length;
    await play(228, [ally]);
    await live.asGM(posted[next], "apply");
    assert.equal(ally.actor.itemTypes.effect.length, 0);
});
