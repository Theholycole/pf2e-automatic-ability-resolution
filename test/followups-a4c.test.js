// (Recheck 113, 2026-12-20) A rolled row is its creature's: a token given another actor since needs that actor's own roll before Apply; a
// shared roll recompared with every row's DC now; the roll's own identifier kept when the context has none; a blocked removal kept out of
// the applied hook; an immunity gained since the card was posted honored at Apply.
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

const { resolveSave } = await import("../../pf2e-resolution-core/src/index.js");
game.modules.get = (id) => (id === "pf2e-resolution-core" ? { api: { registry: { resolve: resolveSave } } } : null);
const hooks = [];
Hooks.callAll = (name, payload) => hooks.push([name, payload]);
const apply = async (m) => { try { await live.asGM(m, "apply"); return null; } catch (error) { return error.message; } };
const appliedChanges = () => hooks.filter(([name]) => name === `${ID}.applied`).at(-1)?.[1]?.changes ?? null;

test("a shared roll recompared with a kept row's new DC on retarget", async () => {
    const m = await post("Call to Halt", [ally, bob]);
    await result(m, "t0", 30);
    const before = bob.actor.getStatistic;
    bob.actor.getStatistic = () => ({ dc: { value: 20 } });
    assert.equal(await retarget(m, [ally, bob]), null);
    assert.deepEqual(stateOf(m).targets.map((t) => [t.name, t.dc, t.total, t.degree]), [["Ally", 20, 30, "criticalSuccess"], ["Bob", 20, 30, "criticalSuccess"]]);
    bob.actor.getStatistic = before;
});

test("the roll's own identifier, with none in the context: kept, and PF2e's reroll of it taken", async () => {
    const m = await post("Call to Halt", [ally, bob]);
    const roll = (total, isReroll) => live.recordResult({ flags: { pf2e: { context: { outcome: "success", isReroll } } }, rolls: [{ options: { identifier: `aar:${m.id}:t0` }, total, dice: [{ total: 12 }] }] });
    await roll(21, false);
    assert.equal(stateOf(m).onceRoll.identifier, `aar:${m.id}:t0`);
    await roll(28, true);
    assert.deepEqual(rows(m), [["Ally", 28, "success"], ["Bob", 28, "failure"]]);
});

test("an immunity gained after the roll: those creatures get nothing at Apply, the hook says nothing for them", async () => {
    const { immunityKey } = await import("../src/live/card.js");
    const slug = immunityKey(plan("Call to Halt"), "Call to Halt");
    const m = await post("Call to Halt", [ally, bob]);
    await result(m, "t0", 30);
    for (const t of [ally, bob]) t.actor.itemTypes.effect = [{ flags: { [ID]: { immunity: { slug, source: src.actor.uuid } } } }];
    assert.equal(await apply(m), null);
    assert.deepEqual(appliedChanges(), []);
    assert.ok(stateOf(m).results.includes("Ally is already immune to Call to Halt: nothing applied to it."));
    for (const t of [ally, bob]) t.actor.itemTypes.effect = [];
});

test("Snuff: a blocked removal is said and left out of the applied hook", async () => {
    for (const t of [ally, lurker]) t.x += 5000;
    const m = await post("Snuff", []);
    assert.deepEqual(rows(m).map((r) => r[0]), ["Stuck"]);
    await result(m, "t0", 20);
    assert.equal(await apply(m), null);
    assert.ok(stateOf(m).results.includes("Stuck is still taking persistent fire damage — its removal was blocked"));
    assert.ok(!appliedChanges().some((change) => change.op === "end"));
    for (const t of [ally, lurker]) t.x -= 5000;
});

test("Snuff: a rolled row whose token is now another creature isn't applied — that creature rolls first", async () => {
    stuck.x += 5000; lurker.x += 5000;
    const m = await post("Snuff", []);
    await result(m, "t0", 20);
    const old = ally.actor;
    const fresh = mk("NewActor", 9000, 20, { fire: true }).actor;
    ally.actor = fresh;
    assert.match(await apply(m), /Ally's token is now another creature — Refresh area to roll for it; nothing was applied/);
    assert.deepEqual([old.itemTypes.condition.length, fresh.itemTypes.condition.length], [1, 1]);
    assert.equal(stateOf(m).status, "open");
    // (Refreshed: a new row for the creature now there, unrolled.)
    assert.equal(await retarget(m, []), null);
    assert.deepEqual(stateOf(m).targets.map((t) => [t.actorUuid, t.degree ?? null]), [[fresh.uuid, null]]);
    ally.actor = old; stuck.x -= 5000; lurker.x -= 5000;
});

// (Recheck 114) Nothing left to end is said and not done; a partial removal names the kind still there once, with how many stayed.
test("the end op: already gone, and partly blocked", async () => {
    const state = (actor) => ({ source: { name: "Venexus" }, targets: [{ id: "t", actorUuid: actor.uuid, name: "Burning" }] });
    const change = () => ({ op: "end", target: "t", what: { conditions: ["persistent-damage-fire"] } });
    const none = { uuid: "Actor.none", itemTypes: { condition: [{ id: "b", slug: "persistent-damage", system: { persistent: { damageType: "bleed" } } }] }, deleteEmbeddedDocuments: async () => assert.fail("nothing to delete") };
    items.set(none.uuid, none);
    await assert.rejects(live.applyChange(change(), state(none)), { blocked: true, message: "Burning already wasn't taking persistent fire damage; nothing to end" });
    const fire = (id) => ({ id, slug: "persistent-damage", system: { persistent: { damageType: "fire" } } });
    const partly = { uuid: "Actor.partly", itemTypes: { condition: [fire("f1"), fire("f2"), { id: "b", slug: "persistent-damage", system: { persistent: { damageType: "bleed" } } }] }, deleteEmbeddedDocuments: async () => { partly.itemTypes.condition = partly.itemTypes.condition.filter((c) => c.id !== "f1"); } };
    items.set(partly.uuid, partly);
    const c = change();
    assert.equal(await live.applyChange(c, state(partly)), "Burning is still taking persistent fire damage — 1 of its 2 couldn't be removed");
    assert.deepEqual(c.ended, { removed: ["f1"], blocked: ["f2"] });
    assert.deepEqual(partly.itemTypes.condition.map((x) => x.id), ["f2", "b"]);
});

// (Recheck 115) A new one made as the old was deleted: still there, not "no longer".
test("the end op: a replacement made during the deletion keeps the status", async () => {
    const fire = (id) => ({ id, slug: "persistent-damage", system: { persistent: { damageType: "fire" } } });
    const actor = { uuid: "Actor.replaced", itemTypes: { condition: [fire("f1")] }, deleteEmbeddedDocuments: async () => { actor.itemTypes.condition = [fire("new")]; } };
    items.set(actor.uuid, actor);
    const change = { op: "end", target: "t", what: { conditions: ["persistent-damage-fire"] } };
    assert.equal(await live.applyChange(change, { source: { name: "Venexus" }, targets: [{ id: "t", actorUuid: actor.uuid, name: "Burning" }] }), "Burning is still taking persistent fire damage — a new one appeared as it was removed");
    assert.deepEqual(change.ended, { removed: ["f1"], blocked: [], appeared: ["new"] });
});
