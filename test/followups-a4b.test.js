// (Recheck 112, 2026-12-20) Step 4 hardening: Call to Halt and Distracting Drone held to their range and count at posting and retarget; one
// shared roll that a stale roll, a retarget or Roll the rest cannot replace (PF2e's reroll of it still can); a hidden immune creature named to
// the GMs only, an immune one kept off on retarget and at Apply; Grasping Bites and Snuff from their own area (Snuff: persistent fire only,
// hidden creatures in it too, no token no card); a blocked removal said as blocked.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const FIX = JSON.parse(fs.readFileSync(new URL("./fixtures/check-assists.json", import.meta.url)));
const users = [{ id: "gm", isGM: true, isSelf: true }];
const items = new Map();
Object.assign(globalThis, {
    Hooks: { on() {}, callAll() {}, once() {} },
    ui: { notifications: { error() {}, warn() {}, info() {} } },
    game: { user: users[0], users: Object.assign(users, { activeGM: users[0] }), modules: { get: () => null }, messages: new Map(), time: { worldTime: 0 }, combat: null, combats: null },
    document: { getElementById: () => true, querySelectorAll: () => [] },
    canvas: { scene: { tokens: [] } },
    ChatMessage: { getWhisperRecipients: () => users, getSpeaker: () => ({ alias: "GM" }), create: async (data) => ({ id: "m", ...data }) },
    fromUuidSync: () => null,
    fromUuid: async (uuid) => items.get(uuid) ?? null
});
const live = await import("../scripts/live.js");
const { compileAbility } = await import("../src/compiler/index.js");
const { cardCheck, recordRoll, degreeFrom } = await import("../src/live/card.js");

const plan = (name) => {
    const fix = FIX[name];
    const actor = { name: fix.creature, type: "npc", items: [], system: { skills: {} } };
    return compileAbility({ type: "action", name, uuid: null, actor, system: { slug: null, actionType: { value: "action" }, actions: { value: fix.actions }, traits: { value: fix.traits }, rules: [], description: { value: fix.description } } }, { actor, pack: fix.pack });
};

const ID = "pf2e-automatic-ability-resolution", posted = [], warnings = [], rolls = [];
globalThis.foundry = { utils: { deepClone: structuredClone } };
ui.notifications.warn = (text) => warnings.push(text);
ChatMessage.create = async (data) => { const m = { id: "m" + posted.length, ...data, getFlag(id, k) { return this.flags[id][k]; }, async update(d) { if (d.content) this.content = d.content; if (d.whisper) this.whisper = d.whisper; if (d[`flags.${ID}.card`]) this.flags[ID].card = d[`flags.${ID}.card`]; return this; } }; posted.push(m); game.messages.set(m.id, m); return m; };
const scene = (canvas.scene = { id: "s", uuid: "Scene.s", grid: { size: 100, distance: 5 }, tokens: [] });
const mk = (name, x, dc, { fire = false, hidden = false, veto = false } = {}) => {
    const actor = { uuid: "Actor." + name, name, type: "npc", isOfType: () => true, traits: new Set(), system: { attributes: { hp: { value: 10, max: 10 } } }, itemTypes: { effect: [], condition: fire ? [{ id: "f", slug: "persistent-damage", system: { persistent: { damageType: "fire" } } }] : [] }, getStatistic: () => ({ dc: { value: dc }, roll: async (o) => rolls.push(o) }), deleteEmbeddedDocuments: async (type, ids) => { if (veto) return []; actor.itemTypes.condition = actor.itemTypes.condition.filter((c) => !ids.includes(c.id)); } };
    const t = { id: name, uuid: "Scene.s.Token." + name, name, actor, parent: scene, x, y: 0, width: 1, height: 1, elevation: 0, hidden, disposition: 1 };
    items.set(t.uuid, t); items.set(actor.uuid, actor); scene.tokens.push(t); return t;
};
const src = mk("Source", 0, 25), ally = mk("Ally", 100, 20, { fire: true }), bob = mk("Bob", 200, 31), far = mk("Far", 1000, 24, { fire: true }), lurker = mk("SecretLurker", 300, 20, { fire: true, hidden: true }), inside = mk("Inside", 0, 18), stuck = mk("Stuck", 400, 20, { fire: true, veto: true });
const stateOf = (m) => m?.flags?.[ID]?.card;
const rows = (m) => stateOf(m)?.targets.map((r) => [r.name, r.total ?? null, r.degree ?? null]);
async function post(name, targets, from = src, p = plan(name)) {
    const start = posted.length; warnings.length = 0;
    await live.playAbility({ name, type: "action", actor: src.actor, uuid: null, system: { traits: { value: [] } } }, p, from, targets);
    return posted.slice(start).find((m) => stateOf(m)) ?? null;
}
async function retarget(m, targets) { try { await live.asGM(m, "targets", null, { targetUuids: targets.map((t) => t.uuid) }); return null; } catch (error) { return error.message; } }
const result = (m, id, total = 30, isReroll = false, natural = 15) => live.recordResult({ flags: { pf2e: { context: { identifier: `aar:${m.id}:${id}`, outcome: "criticalSuccess", isReroll } } }, rolls: [{ total, dice: [{ total: natural }] }] });

test("Call to Halt: chosen creatures within 30 feet, any number; Distracting Drone exactly one within 30 — at posting and retarget", async () => {
    assert.equal(await post("Call to Halt", [far, bob]), null);
    assert.match(warnings[0], /Far isn't within 30 feet/);
    const halt = await post("Call to Halt", [ally, bob]);
    assert.deepEqual(rows(halt).map((r) => r[0]), ["Ally", "Bob"]);
    assert.match(await retarget(halt, [far, bob]), /Far isn't within 30 feet/);
    assert.deepEqual(rows(halt).map((r) => r[0]), ["Ally", "Bob"]);
    assert.equal(await post("Distracting Drone", [ally, bob]), null);
    assert.match(warnings[0], /target exactly one/);
    const drone = await post("Distracting Drone", [ally]);
    assert.match(await retarget(drone, [ally, bob]), /target exactly one/);
    assert.match(await retarget(drone, [far]), /Far isn't within 30 feet/);
    assert.equal(await retarget(drone, [bob]), null);
    assert.deepEqual(rows(drone).map((r) => r[0]), ["Bob"]);
});

test("one shared roll: a stale roll after a retarget isn't taken, an added creature gets that same roll, Roll the rest doesn't roll again; PF2e's reroll of it redoes every row", async () => {
    const m = await post("Call to Halt", [ally, bob]);
    await result(m, "t0", 30);
    assert.deepEqual(rows(m), [["Ally", 30, "criticalSuccess"], ["Bob", 30, "failure"]]);
    assert.equal(await retarget(m, [bob, inside]), null);
    assert.deepEqual(rows(m), [["Bob", 30, "failure"], ["Inside", 30, "criticalSuccess"]]);
    await result(m, "t0", 38);
    await result(m, stateOf(m).targets[1].id, 40);
    assert.deepEqual(rows(m), [["Bob", 30, "failure"], ["Inside", 30, "criticalSuccess"]]);
    const before = rolls.length;
    await live.asGM(m, "roll-all");
    assert.equal(rolls.length, before);
    await result(m, "t0", 42, true);
    assert.deepEqual(rows(m), [["Bob", 42, "criticalSuccess"], ["Inside", 42, "criticalSuccess"]]);
    // (A roll for a row that's gone, on a card not yet rolled: not taken, nothing filled.)
    const fresh = await post("Call to Halt", [ally, bob]);
    await retarget(fresh, [bob]);
    await result(fresh, "t0", 35);
    assert.deepEqual(rows(fresh), [["Bob", null, null]]);
});

test("immunity: a hidden immune creature isn't named on a public card; an immune one stays off on retarget and gets nothing at Apply", async () => {
    const { immunityKey } = await import("../src/live/card.js");
    const halt = plan("Call to Halt");
    const flag = { flags: { [ID]: { immunity: { slug: immunityKey(halt, "Call to Halt"), source: src.actor.uuid } } } };
    lurker.actor.itemTypes.effect = [flag];
    const m = await post("Call to Halt", [bob, lurker]);
    assert.deepEqual(rows(m).map((r) => r[0]), ["Bob"]);
    assert.ok(!m.content.includes("SecretLurker") && !JSON.stringify(m.flags).includes("SecretLurker"));
    ally.actor.itemTypes.effect = [flag];
    assert.equal(await retarget(m, [ally, bob]), null);
    assert.deepEqual(rows(m).map((r) => r[0]), ["Bob"]);
    ally.actor.itemTypes.effect = []; lurker.actor.itemTypes.effect = [];
});

test("Grasping Bites: the creatures in its space, refreshed from it; Snuff: its 30 feet, only persistent fire, hidden ones on a GM card, no token no card", async () => {
    const bites = plan("Grasping Bites");
    assert.equal(bites?.targeting?.inSpace, true);
    {
        const m = await post("Grasping Bites", [ally], src, bites);
        assert.deepEqual(rows(m).map((r) => r[0]), ["Inside"]);
        await retarget(m, [far, bob]);
        assert.deepEqual(rows(m).map((r) => r[0]), ["Inside"]);
    }
    const snuff = await post("Snuff", [bob]);
    assert.deepEqual(rows(snuff).map((r) => r[0]), ["Ally", "SecretLurker", "Stuck"]);
    assert.ok(snuff.whisper?.length, "a hidden creature on it: the GMs' card");
    await retarget(snuff, [far, bob]);
    assert.deepEqual(rows(snuff).map((r) => r[0]), ["Ally", "SecretLurker", "Stuck"]);
    assert.equal(await post("Snuff", [bob], null), null);
    assert.match(warnings[0], /its area is around its token/);
});

test("a removal the server blocked is said as blocked, not as gone", async () => {
    // (Recheck 113: thrown as blocked — Apply says it and leaves it out of what was done.)
    await assert.rejects(live.applyChange({ op: "end", target: "t", what: { conditions: ["persistent-damage-fire"] } }, { source: { name: "Venexus" }, targets: [{ id: "t", actorUuid: stuck.actor.uuid, name: "Stuck" }] }), { blocked: true, message: "Stuck is still taking persistent fire damage — its removal was blocked" });
});
