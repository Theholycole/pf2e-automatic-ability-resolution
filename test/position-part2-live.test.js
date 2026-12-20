// (2026-12-20, saves audit "Position" family part 2) Tangling Kelp: "attempts a melee attack against a zombie grindylow with a bludgeoning or
// slashing weapon" — not unarmed, not a weapon known to deal neither; one of unknown type, offered with the GM's question.
import test from "node:test";
import assert from "node:assert/strict";

const { setUpReactions } = await import("../scripts/reactions.js");
let posts = [];
const hooks = {};
const scene = { id: "scene", grid: { size: 100, distance: 5 } };
const mon = { id: "m", uuid: "Token.m", name: "Grindylow", x: 0, y: 0, elevation: 0, level: "ground", parent: scene, disposition: -1, actor: { type: "npc", uuid: "Actor.m", name: "Grindylow", conditions: { active: [] }, itemTypes: { effect: [], action: [{ name: "Tangling Kelp", uuid: "Item.kelp", system: { actionType: { value: "reaction" } } }] }, system: { actions: [] } } };
const hero = { id: "h", uuid: "Token.h", name: "Fighter", disposition: 1, x: 100, y: 0, elevation: 0, level: "ground", parent: scene, actor: { type: "character", isOfType: () => true, itemTypes: { effect: [], action: [] } } };
scene.tokens = [mon, hero];
Object.assign(globalThis, { Hooks: { on: (key, fn) => (hooks[key] = fn) }, document: { querySelectorAll: () => [] }, fromUuidSync: (uuid) => (uuid === "Token.m" ? mon : uuid === "Token.h" ? hero : null), fromUuid: async (uuid) => (uuid === "Token.m" ? mon : uuid === "Token.h" ? hero : uuid === "Item.kelp" ? mon.actor.itemTypes.action[0] : null), game: { user: { isGM: true }, users: { activeGM: { isSelf: true } }, combats: [{ scene, started: true, combatants: [{ tokenId: "m" }, { tokenId: "h" }] }], messages: { contents: [] } }, ChatMessage: { getWhisperRecipients: () => [], getSpeaker() {}, create: async (data) => posts.push(data) } });
const none = () => ({ damage: { mode: "none", multiplier: 0, sourceComponentIds: [] }, effects: [] });
const kelp = { targeting: { target: "the triggering creature", range: null, area: null }, trigger: { event: "attacked", reaction: true, melee: true, weapon: true, damageTypes: ["bludgeoning", "slashing"] }, resolution: { kind: "save", check: { roll: "save", statistic: "reflex", basic: false, against: { dc: "fixed", value: 15 } }, outcomes: { criticalSuccess: none(), success: none(), failure: none(), criticalFailure: none() } } };
setUpReactions({ compileItem: () => kelp });

const attack = async (options) => {
    posts = [];
    hooks.createChatMessage({ token: hero, flags: { pf2e: { context: { type: "attack-roll", target: { token: "Token.m" }, outcome: "success", options } } } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    return posts;
};

test("Tangling Kelp: a slashing weapon offered; piercing, unarmed or ranged not; an unknown type offered with the question", async () => {
    assert.equal((await attack(["item:damage:type:slashing"])).length, 1);
    assert.equal((await attack(["item:damage:type:piercing"])).length, 0);
    assert.equal((await attack(["item:category:unarmed", "item:damage:type:bludgeoning"])).length, 0);
    assert.equal((await attack(["item:ranged", "item:damage:type:slashing"])).length, 0);
    const unknown = await attack([]);
    assert.equal(unknown.length, 1);
    assert.match(JSON.stringify(unknown[0]), /bludgeoning or slashing one\?/);
});
