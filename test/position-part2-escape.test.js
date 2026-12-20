// (Recheck 43) Hundred Deadly Feet: "A creature Grabbed by the ōmukade fails a check to Escape" — offered only for a creature it holds: none for
// one not Grabbed or held by another known holder; the GM asked about a hold of unknown source.
import test from "node:test";
import assert from "node:assert/strict";

const ID = "pf2e-automatic-ability-resolution";
const { setUpReactions } = await import("../scripts/reactions.js");
let posts = [];
const hooks = {};
const scene = { id: "scene", grid: { size: 100, distance: 5 } };
const mon = { id: "m", uuid: "Token.m", name: "Omukade", x: 0, y: 0, elevation: 0, level: "ground", parent: scene, disposition: -1, actor: { type: "npc", uuid: "Actor.m", name: "Omukade", conditions: { active: [] }, itemTypes: { effect: [], action: [{ name: "Hundred Deadly Feet", uuid: "Item.feet", system: { actionType: { value: "reaction" } } }] }, system: { actions: [] } } };
const hero = { id: "h", uuid: "Token.h", name: "Hero", disposition: 1, x: 100, y: 0, elevation: 0, level: "ground", parent: scene, actor: { type: "character", isOfType: () => true, itemTypes: { effect: [], action: [], condition: [] } } };
scene.tokens = [mon, hero];
Object.assign(globalThis, { Hooks: { on: (key, fn) => (hooks[key] = fn) }, document: { querySelectorAll: () => [] }, fromUuidSync: () => null, fromUuid: async () => null, game: { user: { isGM: true }, users: { activeGM: { isSelf: true } }, combats: [{ scene, started: true, combatants: [{ tokenId: "m" }, { tokenId: "h" }] }], messages: { contents: [] } }, ChatMessage: { getWhisperRecipients: () => [], getSpeaker() {}, create: async (data) => posts.push(data) } });
const none = () => ({ damage: { mode: "none", multiplier: 0, sourceComponentIds: [] }, effects: [] });
setUpReactions({ compileItem: () => ({ targeting: { target: "the attacker", range: "touch", area: null }, trigger: { event: "escape-failed", reaction: true }, resolution: { kind: "save", check: { roll: "save", statistic: "fortitude", basic: false, against: { dc: "fixed", value: 17 } }, outcomes: { criticalSuccess: none(), success: none(), failure: none(), criticalFailure: none() } } }) });

const escape = async ({ grabbed = false, by = null }) => {
    posts = [];
    hero.actor.itemTypes.condition = grabbed ? [{ slug: "grabbed", active: true, id: "g" }] : [];
    hero.actor.itemTypes.effect = by ? [{ id: "e", flags: { [ID]: { timedCondition: { slug: "grabbed", sourceActorUuid: by } } } }] : [];
    hooks.createChatMessage({ token: hero, flags: { pf2e: { context: { type: "skill-check", outcome: "failure", options: ["action:escape"] } } } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    return posts;
};

test("Hundred Deadly Feet: not Grabbed or held by another, none; unknown, asked; its own, offered", async () => {
    assert.equal((await escape({})).length, 0);
    assert.equal((await escape({ grabbed: true, by: "Actor.net" })).length, 0);
    const unknown = await escape({ grabbed: true });
    assert.equal(unknown.length, 1);
    assert.match(JSON.stringify(unknown[0]), /Is Hero held by Omukade\?/);
    const mine = await escape({ grabbed: true, by: "Actor.m" });
    assert.equal(mine.length, 1);
    assert.doesNotMatch(JSON.stringify(mine[0]), /held by Omukade\?/);
});
