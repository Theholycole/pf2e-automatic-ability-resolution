// (2026-12-20, Astra's batch-4 review, from its reaction.mjs: a ranged attack beside a guard on another level of the scene set off its
// Reactive Strike.) Reactions are offered on the same level only; an elevated creature on the same level within reach still is.
import test from "node:test";
import assert from "node:assert/strict";

const { setUpReactions } = await import("../scripts/reactions.js");
let posts = [];
const hooks = {};
const scene = { id: "scene", grid: { size: 100, distance: 5 } };
const mon = { id: "m", uuid: "Token.m", name: "Guard", x: 0, y: 0, elevation: 0, level: "ground", parent: scene, disposition: -1, actor: { type: "npc", uuid: "Actor.m", name: "Guard", conditions: { active: [] }, itemTypes: { effect: [], action: [{ name: "Reactive Strike", system: { actionType: { value: "reaction" } } }] }, system: { actions: [{ type: "strike", slug: "claw", label: "Claw" }] } } };
const hero = { id: "h", uuid: "Token.h", name: "Archer", disposition: 1, x: 100, y: 0, elevation: 0, parent: scene, actor: { type: "character", isOfType: () => true, itemTypes: { effect: [], action: [] } } };
scene.tokens = [mon, hero];
Object.assign(globalThis, { Hooks: { on: (key, fn) => (hooks[key] = fn) }, document: { querySelectorAll: () => [] }, game: { user: { isGM: true }, users: { activeGM: { isSelf: true } }, combats: [{ scene, started: true, combatants: [{ tokenId: "m" }, { tokenId: "h" }] }], messages: { contents: [] } }, ChatMessage: { getWhisperRecipients: () => [], getSpeaker() {}, create: async (data) => posts.push(data) } });
setUpReactions({ compileItem: () => ({ builtin: "reactive-strike" }) });

const offers = async (level, elevation = 0) => {
    posts = [];
    Object.assign(hero, { level, elevation });
    hooks.createChatMessage({ token: hero, flags: { pf2e: { context: { type: "attack-roll", options: ["item:ranged"] } } } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    return posts.length;
};

test("a ranged attack in reach on the same level: offered", async () => assert.equal(await offers("ground"), 1));
test("the same square on another level: not offered", async () => assert.equal(await offers("upper"), 0));
test("on the same level, raised 5 feet, still in reach: offered", async () => assert.equal(await offers("ground", 5), 1));
