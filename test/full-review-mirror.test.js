// (2026-12-20, Astra's full Ability review standards 3) A hidden creature's save card: the GMs' alone, unnamed; a companion for the visible,
// player-owned targets with their rows only, no hidden name, and no buttons for a GM. (Checked live with a Player client the same day.)
import test from "node:test";
import assert from "node:assert/strict";

const ID = "pf2e-automatic-ability-resolution";
const posted = [];
const users = [{ id: "gm", isGM: true }, { id: "player", isGM: false }];
const heroActor = { uuid: "Actor.hero", testUserPermission: (user) => user.id === "player" };
Object.assign(globalThis, {
    Hooks: { on() {}, callAll() {} },
    ui: { notifications: { error() {}, warn() {} } },
    game: { user: users[0], users: Object.assign(users, { activeGM: users[0] }), modules: { get: () => null }, messages: new Map() },
    document: { getElementById: () => true, querySelectorAll: () => [] },
    ChatMessage: { getSpeaker: () => ({ alias: "Lurker" }), create: async (data) => { posted.push(data); return { id: `m${posted.length}`, ...data }; } },
    fromUuidSync: (uuid) => (uuid === "Actor.hero" ? heroActor : null),
    fromUuid: async () => null
});
const live = await import("../scripts/live.js");

const none = { mode: "none", multiplier: 0, sourceComponentIds: [] };
const row = () => ({ damage: { ...none }, effects: [] });
const plan = { modelVersion: 13, source: { name: "Spit" }, rank: 1, traits: [], activation: { time: "reaction", traits: [] }, automation: { level: "automatic" }, targeting: { target: "1 creature", range: null, area: null }, trigger: { event: "use" }, resolution: { kind: "save", check: { roll: "save", statistic: "reflex", against: { dc: "fixed", value: 18 } }, sharedDamage: null, outcomes: { criticalSuccess: row(), success: row(), failure: row(), criticalFailure: row() } } };

test("a hidden source: the card is whispered to the GMs, unnamed; the Player's target gets its own row on a companion", async () => {
    const lurker = { uuid: "Token.lurker", name: "Lurker", hidden: true, actor: { uuid: "Actor.lurker", name: "Lurker" } };
    const hero = { document: { uuid: "Token.hero" }, uuid: "Token.hero", name: "Hero", actor: heroActor };
    const goblin = { document: { uuid: "Token.gob" }, uuid: "Token.gob", name: "Goblin", actor: { uuid: "Actor.gob", testUserPermission: () => false } };
    await live.postCard({ plan, item: { name: "Spit", uuid: null, level: 1 }, sourceActor: lurker.actor, sourceToken: lurker, tokens: [hero, goblin] });
    const [card, mirror] = posted;
    assert.deepEqual({ whisper: card.whisper, alias: card.speaker.alias }, { whisper: ["gm"], alias: "GM" });
    const flag = mirror.flags[ID].saveMirror;
    assert.deepEqual(mirror.whisper.sort(), ["gm", "player"]);
    assert.deepEqual(flag.targets.map((target) => target.name), ["Hero"]);
    assert.equal(flag.cardId, "m1");
    assert.doesNotMatch(mirror.content + JSON.stringify(flag), /Lurker/);
});
