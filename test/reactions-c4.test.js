// (Follow-up audit C4, 2026-12-20) The reaction offers its readings set off: Retaliate when its ward is attacked from within its reach,
// Nauseating Glyphs on a weapon hit its +2 AC undoes (not a spell attack), Counter-Charge on a critically failed Strike at it from within reach
// (the GM confirming the Stride and the melee weapon). Plans compiled from the pack text (test/fixtures/reactions-c4.json).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const FIX = JSON.parse(fs.readFileSync(new URL("./fixtures/reactions-c4.json", import.meta.url)));
const { compileAbility } = await import("../src/compiler/index.js");
const { setUpReactions } = await import("../scripts/reactions.js");
let posts = [];
const hooks = {};
const plans = new Map();
const scene = { id: "scene", grid: { size: 100, distance: 5 } };
const monster = (key) => {
    const fix = FIX[key];
    const reaction = { name: key.split(" | ")[0], uuid: `Item.${fix.id}`, system: { actionType: { value: fix.actionType }, actions: { value: fix.actions }, traits: { value: fix.traits }, rules: fix.rules, description: { value: fix.description }, slug: null }, type: "action" };
    const actor = { type: "npc", uuid: `Actor.${fix.id}`, name: fix.creature, conditions: { active: [] }, itemTypes: { effect: [], action: [reaction] }, items: fix.strikes.map((strike) => ({ type: "melee", name: strike.name, system: { traits: { value: strike.traits } } })),
        system: { actions: fix.strikes.map((strike) => ({ type: "strike", slug: strike.name.toLowerCase().replace(/\W+/g, "-"), label: strike.name, item: { isMelee: true, isRanged: false } })) }, getReach: () => 5 };
    reaction.actor = actor;
    plans.set(reaction.name, compileAbility(reaction, { actor, pack: fix.pack }));
    return { id: "m", uuid: "Token.m", name: fix.creature, x: 0, y: 0, level: "ground", parent: scene, disposition: -1, actor };
};
const hero = { id: "h", uuid: "Token.h", name: "Hero", disposition: 1, x: 100, y: 0, level: "ground", parent: scene, actor: { type: "character", uuid: "Actor.h", isOfType: () => true, itemTypes: { effect: [], action: [] } } };
let tokens = [];
Object.assign(globalThis, {
    Hooks: { on: (key, fn) => (hooks[key] = fn) },
    document: { querySelectorAll: () => [] },
    game: { user: { isGM: true }, users: { activeGM: { isSelf: true } }, combats: [], messages: { contents: [] } },
    ChatMessage: { getWhisperRecipients: () => [], getSpeaker() {}, create: async (data) => posts.push(data) },
    fromUuid: async (uuid) => tokens.find((token) => token.uuid === uuid) ?? null,
    fromUuidSync: (uuid) => tokens.find((token) => token.uuid === uuid) ?? null
});
setUpReactions({ compileItem: (item) => plans.get(item.name) ?? null });
const placed = (...list) => { tokens = list; scene.tokens = list; game.combats = [{ scene, started: true, round: 1, turn: 0, combatants: list.map((token) => ({ tokenId: token.id })), turns: [] }]; };
const attack = async ({ target, outcome, total = 21, dc = 20, options = [] }) => {
    posts = [];
    await hooks.createChatMessage({ id: `msg${Math.random()}`, rolls: [{ total, dice: [{ total: 10 }] }], token: hero, flags: { pf2e: { context: { target: { token: target.uuid }, dc: { value: dc }, outcome, type: "attack-roll", options } } } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    return posts.length;
};

test("Retaliate: its ward attacked from within its reach — offered; from farther off, not", async () => {
    const guard = monster("Retaliate | Thorn Guardian");
    const ward = { ...guard, id: "w", uuid: "Token.w", name: "Ward", x: 0, y: 100, actor: { type: "npc", uuid: "Actor.w", isOfType: () => true, conditions: { active: [] }, itemTypes: { effect: [], action: [] }, system: { actions: [] } } };
    hero.x = 100;
    placed(guard, hero, ward);
    assert.equal(await attack({ target: ward, outcome: "success" }), 1);
    hero.x = 1000;
    assert.equal(await attack({ target: ward, outcome: "success" }), 0);
});

test("Nauseating Glyphs: a weapon hit its +2 AC undoes — offered; a spell attack, not", async () => {
    const lord = monster("Nauseating Glyphs | Lord Pandelay");
    hero.x = 100;
    placed(lord, hero);
    assert.equal(await attack({ target: lord, outcome: "success" }), 1);
    assert.equal(await attack({ target: lord, outcome: "success", options: ["item:type:spell"] }), 0);
});

test("Counter-Charge: a critically failed Strike at it from within reach — offered, the GM confirming the rest; from farther off, not", async () => {
    const rhino = monster("Counter-Charge | Rhino Warriors");
    hero.x = 100;
    placed(rhino, hero);
    assert.equal(await attack({ target: rhino, outcome: "criticalFailure", total: 5 }), 1);
    assert.match(JSON.stringify(posts), /Stride within reach first/);
    hero.x = 1000;
    assert.equal(await attack({ target: rhino, outcome: "criticalFailure", total: 5 }), 0);
});

test("Astra's C4 review: Retaliate not on an attack on itself; Glyphs on an unchanged hit, not an unarmed one; the Glare's own question", async () => {
    const guard = monster("Retaliate | Thorn Guardian");
    hero.x = 1000;
    placed(guard, hero);
    assert.equal(await attack({ target: guard, outcome: "success" }), 0);
    const lord = monster("Nauseating Glyphs | Lord Pandelay");
    hero.x = 100;
    placed(lord, hero);
    assert.equal(await attack({ target: lord, outcome: "success", total: 30 }), 1);
    assert.equal(await attack({ target: lord, outcome: "success", options: ["item:trait:unarmed"] }), 0);
    const viro = monster("Retributive Glare | Fiendish Viro Ahala");
    placed(viro, hero);
    assert.equal(await attack({ target: viro, outcome: "success" }), 1);
    assert.match(JSON.stringify(posts), /Did that creature damage it/);
});
