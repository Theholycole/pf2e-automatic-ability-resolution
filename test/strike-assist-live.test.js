// (Recheck 22/23) A Strike assist's pending Strike: a spell's attack roll never takes it (origin a spell, or its slug alone); a Strike an
// Effect grants (a stance's, by its roll options) still does.
import test from "node:test";
import assert from "node:assert/strict";

const posted = [];
const users = [{ id: "gm", isGM: true }];
const scene = { uuid: "Scene.t", grid: { size: 100, distance: 5 }, tokens: [] };
const tokenOf = (name, x) => { const actor = { uuid: `Actor.${name}`, name, type: "npc", system: { attributes: { hp: { value: 30, max: 30 } } }, itemTypes: { action: [], condition: [], effect: [] }, conditions: { active: [] }, isOfType: (kind) => kind === "creature" }; return { id: name, uuid: `Token.${name}`, name, parent: scene, x, y: 0, width: 1, height: 1, elevation: 0, actor, object: null }; };
const src = tokenOf("Inquisitor", 0);
const ally = tokenOf("Ally", 100);
scene.tokens.push(src, ally);
ally.object = { document: ally, name: ally.name, actor: ally.actor };
const items = new Map();
Object.assign(globalThis, {
    Hooks: { on() {}, callAll() {} },
    ui: { notifications: { error() {}, warn() {} } },
    game: { user: users[0], users: Object.assign(users, { activeGM: users[0] }), modules: { get: () => null }, messages: new Map(), time: { worldTime: 0 } },
    document: { getElementById: () => true, querySelectorAll: () => [] },
    canvas: { scene },
    ChatMessage: { getWhisperRecipients: () => users, getSpeaker: () => ({ alias: "Inquisitor" }), create: async (data) => { posted.push(data); return { id: `m${posted.length}`, ...data }; } },
    fromUuidSync: () => null,
    fromUuid: async (uuid) => items.get(uuid) ?? [...scene.tokens, ...scene.tokens.map((token) => token.actor)].find((each) => each.uuid === uuid) ?? null
});
users[0].isSelf = true;
const live = await import("../scripts/live.js");

const assist = { builtin: "strike-activity", actions: 1, strides: 0, strike: null, anyStrike: true, attackBonus: 0, damageBonus: 0, offGuard: false, requires: null, oncePerFight: false, onHit: { conditions: [], critical: null, push: null, damage: [], save: null, size: null }, strikeAssist: true, gmText: "He makes a Strike." };
const roll = (item, options) => { items.set(item.uuid, item); return live.cardsForRiders({ token: src, flags: { pf2e: { origin: { uuid: item.uuid }, context: { type: "attack-roll", target: { token: ally.uuid }, outcome: "success", options } } } }); };
const receipts = () => posted.filter((data) => /applies its printed result/.test(data.content)).length;

test("a spell's attack roll leaves the assist pending; the Strike after it takes it", async () => {
    await live.playAbility({ name: "Silencing Strike", actor: src.actor, uuid: null, system: {} }, assist, src, []);
    await roll({ name: "Ignition", type: "spell", uuid: "Item.spell", actor: src.actor, system: {} }, ["item:slug:ignition"]);
    await roll({ name: "Ignition", type: "spell", uuid: "Item.spell", actor: src.actor, system: {} }, ["item:slug:ignition", "item:type:spell", "item:ranged"]);
    assert.equal(receipts(), 0);
    await roll({ name: "Harrow Card", type: "melee", uuid: "Item.card", actor: src.actor, isRanged: true, system: { traits: { value: ["thrown"] } } }, ["item:ranged"]);
    assert.equal(receipts(), 1);
});

test("a stance's Effect-granted Strike still takes it", async () => {
    posted.length = 0;
    await live.playAbility({ name: "Silencing Strike", actor: src.actor, uuid: null, system: {} }, assist, src, []);
    await roll({ name: "Wolf Stance", type: "effect", uuid: "Item.stance", actor: src.actor, system: {} }, ["origin:item:slug:wolf-jaws", "item:melee"]);
    assert.equal(receipts(), 1);
});
