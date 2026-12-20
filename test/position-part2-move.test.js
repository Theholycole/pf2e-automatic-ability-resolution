// (Recheck 43) Snatch Up: only leaving the swarm's space, not a step inside a 2×2 swarm; Cloying Pull: moving farther from it, not sideways.
import test from "node:test";
import assert from "node:assert/strict";

const { setUpReactions } = await import("../scripts/reactions.js");
const { readReactionTrigger } = await import("../src/compiler/monster.js");
let posts = [];
const hooks = {};
const scene = { id: "scene", grid: { size: 100, distance: 5 } };
const npc = (id, name, width, reaction) => ({ id, uuid: `Token.${id}`, name, x: 0, y: 0, width, height: width, elevation: 0, level: "ground", parent: scene, disposition: -1, actor: { type: "npc", uuid: `Actor.${id}`, name, getReach: () => 10, conditions: { active: [] }, itemTypes: { effect: [], action: [{ name: reaction, uuid: `Item.${id}`, system: { actionType: { value: "reaction" } } }] }, system: { actions: [] } } });
const swarm = npc("s", "Swarm", 2, "Snatch Up");
const alapolo = npc("a", "Alapolo", 1, "Cloying Pull");
const hero = { id: "h", uuid: "Token.h", name: "Hero", disposition: 1, x: 0, y: 0, width: 1, height: 1, elevation: 0, level: "ground", parent: scene, actor: { type: "character", isOfType: () => true, itemTypes: { effect: [], action: [] } } };
const none = () => ({ damage: { mode: "none", multiplier: 0, sourceComponentIds: [] }, effects: [] });
const card = (trigger) => ({ targeting: { target: "the triggering creature", range: null, area: null }, trigger, resolution: { kind: "save", check: { roll: "save", statistic: "reflex", basic: false, against: { dc: "fixed", value: 15 } }, outcomes: { criticalSuccess: none(), success: none(), failure: none(), criticalFailure: none() } } });
const plans = { "Snatch Up": card(readReactionTrigger("A creature leaves the swarm's space")), "Cloying Pull": card(readReactionTrigger("A creature within the alapolo's reach attempts to move away from the alapolo")) };
Object.assign(globalThis, { Hooks: { on: (key, fn) => (hooks[key] = fn) }, document: { querySelectorAll: () => [] }, fromUuidSync: () => null, fromUuid: async () => null, game: { user: { isGM: true }, users: { activeGM: { isSelf: true } }, combats: [{ scene, started: true, combatants: [{ tokenId: "s" }, { tokenId: "a" }, { tokenId: "h" }] }], messages: { contents: [] } }, ChatMessage: { getWhisperRecipients: () => [], getSpeaker() {}, create: async (data) => posts.push(data) } });
setUpReactions({ compileItem: (item) => plans[item.name] ?? null });

const move = async (only, from, to) => {
    posts = [];
    scene.tokens = [only, hero];
    Object.assign(hero, { x: to.x, y: to.y });
    hooks.moveToken(hero, { origin: { ...from, width: 1, height: 1 }, passed: { waypoints: [{ ...to, width: 1, height: 1, action: "walk" }] } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    return posts.length;
};

test("Snatch Up: a step inside the 2×2 swarm isn't leaving; stepping out is", async () => {
    assert.equal(plans["Snatch Up"].trigger.within, 0);
    assert.equal(await move(swarm, { x: 0, y: 0 }, { x: 100, y: 0 }), 0);
    assert.equal(await move(swarm, { x: 100, y: 0 }, { x: 200, y: 0 }), 1);
});

test("Cloying Pull: sideways at the same distance isn't moving away; stepping farther is", async () => {
    assert.equal(await move(alapolo, { x: 100, y: 0 }, { x: 100, y: 100 }), 0);
    assert.equal(await move(alapolo, { x: 100, y: 0 }, { x: 200, y: 0 }), 1);
});

// (Recheck 44) Snatch Up in height: leaving 30 feet above a ground swarm isn't leaving its space; rising out of it is. Cloying Pull on any outward
// leg: 10 → 5 → 10 feet.
test("Snatch Up counts elevation; Cloying Pull checks each leg", async () => {
    const high = async (from, to) => {
        posts = [];
        scene.tokens = [swarm, hero];
        hooks.moveToken(hero, { origin: { ...from, width: 1, height: 1 }, passed: { waypoints: [{ ...to, width: 1, height: 1, action: "fly" }] } });
        await new Promise((resolve) => setTimeout(resolve, 20));
        return posts.length;
    };
    assert.equal(await high({ x: 100, y: 0, elevation: 30 }, { x: 200, y: 0, elevation: 30 }), 0);
    assert.equal(await high({ x: 0, y: 0, elevation: 0 }, { x: 0, y: 0, elevation: 30 }), 1);
    alapolo.actor.getReach = () => 5;
    posts = [];
    scene.tokens = [alapolo, hero];
    hooks.moveToken(hero, { origin: { x: 200, y: 0, width: 1, height: 1 }, passed: { waypoints: [{ x: 100, y: 0, width: 1, height: 1, action: "walk" }, { x: 200, y: 0, width: 1, height: 1, action: "walk" }] } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(posts.length, 1);
});
