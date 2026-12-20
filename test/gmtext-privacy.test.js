// (Recheck 17/18) An assist card's printed text: never in the public card's content or stored flags, only in the GMs' whisper.
import test from "node:test";
import assert from "node:assert/strict";

const posted = [];
const users = [{ id: "gm", isGM: true }, { id: "player", isGM: false }];
Object.assign(globalThis, {
    Hooks: { on() {}, callAll() {} },
    ui: { notifications: { error() {}, warn() {} } },
    game: { user: users[0], users: Object.assign(users, { activeGM: users[0] }), modules: { get: () => null }, messages: new Map() },
    document: { getElementById: () => true, querySelectorAll: () => [] },
    ChatMessage: { getSpeaker: () => ({ alias: "Goblin" }), create: async (data) => { posted.push(data); return { id: `m${posted.length}`, ...data }; } },
    fromUuidSync: () => null,
    fromUuid: async () => null
});
const live = await import("../scripts/live.js");

const none = { mode: "none", multiplier: 0, sourceComponentIds: [] };
const row = () => ({ damage: { ...none }, effects: [] });
const SECRET = "Arudora's mirror shows the hidden vault.";
const plan = { modelVersion: 13, source: { name: "Mirror Gaze" }, rank: 1, traits: [], activation: { time: "action", traits: [] }, automation: { level: "automatic" }, targeting: { target: "1 creature", range: null, area: null }, trigger: { event: "use" }, assist: true, notes: ["The GM applies its results by hand."], gmText: SECRET, resolution: { kind: "save", check: { roll: "save", statistic: "will", against: { dc: "fixed", value: 20 } }, sharedDamage: null, outcomes: { criticalSuccess: row(), success: row(), failure: row(), criticalFailure: row() } } };

test("save assist: gmText kept off the public card (content and flags) and whispered whole to the GMs", async () => {
    const goblin = { uuid: "Token.gob", name: "Goblin", actor: { uuid: "Actor.gob", name: "Goblin" } };
    const hero = { document: { uuid: "Token.hero" }, uuid: "Token.hero", name: "Hero", actor: { uuid: "Actor.hero", testUserPermission: () => true } };
    await live.postCard({ plan, item: { name: "Mirror Gaze", uuid: null, level: 1 }, sourceActor: goblin.actor, sourceToken: goblin, tokens: [hero] });
    const card = posted.find((data) => data.flags);
    assert.ok(card, "the card was posted");
    assert.equal(card.whisper, undefined, "the card itself is public");
    assert.doesNotMatch(String(card.content) + JSON.stringify(card.flags), /Arudora/);
    const note = posted.find((data) => data !== card && /Arudora/.test(String(data.content)));
    assert.ok(note, "the GMs get the printed text");
    assert.deepEqual(note.whisper, ["gm"]);
});
