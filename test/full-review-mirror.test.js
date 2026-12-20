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

// (Recheck 2: the save's traits that bonuses key on travel as words; a target change rebuilds the companion with the new row ids.)
test("the companion carries the save's safe traits and is rebuilt on a target change", async () => {
    posted.length = 0;
    const msgs = game.messages;
    const create = ChatMessage.create;
    ChatMessage.create = async (data) => {
        const message = { id: `c${posted.length + 1}`, ...data, getFlag(id, key) { return this.flags[id][key]; }, async update(changes) { for (const [key, value] of Object.entries(changes)) { const path = key.split("."); const last = path.pop(); path.reduce((o, k) => (o[k] ??= {}), this)[last] = value; } }, async delete() { msgs.delete(this.id); } };
        posted.push(message); msgs.set(message.id, message); return message;
    };
    try {
        const lurker = { uuid: "Token.lurker", name: "Lurker", hidden: true, actor: { uuid: "Actor.lurker", name: "Lurker", level: 1 } };
        const hero = { document: { uuid: "Token.hero" }, uuid: "Token.hero", name: "Hero", actor: heroActor };
        const scared = { ...plan, traits: ["incapacitation", "fear", "mental", "secretive-homebrew"] };
        await live.postCard({ plan: scared, item: { name: "Spit", uuid: null, level: 1 }, sourceActor: lurker.actor, sourceToken: lurker, tokens: [hero] });
        const [card, mirror] = posted;
        assert.deepEqual(mirror.flags[ID].saveMirror.check.traits.sort(), ["fear", "incapacitation", "mental"]);
        globalThis.fromUuid = async (uuid) => (uuid === "Token.hero" ? hero : null);
        game.user.isSelf = true;
        await live.asGM(card, "targets", null, { targetUuids: ["Token.hero"] });
        const fresh = posted.at(-1);
        assert.notEqual(fresh.id, mirror.id);
        assert.equal(msgs.has(mirror.id), false, "the old companion is gone");
        assert.deepEqual(fresh.flags[ID].saveMirror.targets.map((target) => target.id), card.flags[ID].card.targets.map((target) => target.id));
    } finally { ChatMessage.create = create; globalThis.fromUuid = async () => null; }
});

test("a public save retargeted onto a hidden creature: whispered to the GMs in the same write that adds it", async () => {
    posted.length = 0;
    const writes = [];
    const create = ChatMessage.create;
    ChatMessage.create = async (data) => { const message = { id: `p${posted.length + 1}`, ...data, getFlag(id, key) { return this.flags[id][key]; }, async update(changes) { writes.push(changes); for (const [key, value] of Object.entries(changes)) { if (!key.includes(".")) { this[key] = value; continue; } const path = key.split("."); const last = path.pop(); path.reduce((o, k) => (o[k] ??= {}), this)[last] = value; } }, async delete() {} }; posted.push(message); game.messages.set(message.id, message); return message; };
    try {
        const goblin = { uuid: "Token.gob2", name: "Goblin", actor: { uuid: "Actor.gob2", name: "Goblin" } };
        const hero = { document: { uuid: "Token.hero" }, uuid: "Token.hero", name: "Hero", actor: heroActor };
        const secret = { uuid: "Token.secret", name: "SecretEnemy", hidden: true, actor: { uuid: "Actor.secret", testUserPermission: () => false } };
        const card = await live.postCard({ plan, item: { name: "Spit", uuid: null, level: 1 }, sourceActor: goblin.actor, sourceToken: goblin, tokens: [hero] });
        assert.equal(card.whisper, undefined);
        globalThis.fromUuid = async (uuid) => ({ "Token.hero": hero, "Token.secret": secret, "Token.gob2": goblin })[uuid] ?? null;
        game.user.isSelf = true;
        await live.asGM(card, "targets", null, { targetUuids: ["Token.hero", "Token.secret"] });
        const first = writes.find((changes) => String(changes.content ?? "").includes("SecretEnemy"));
        assert.deepEqual(first.whisper, ["gm"]);
    } finally { ChatMessage.create = create; globalThis.fromUuid = async () => null; }
});

// (First save review: the way-picker's audience as any card's — a hidden source or creature makes it the GMs', unnamed.)
test("a way-picker with a hidden source and a hidden creature: whispered to the GMs, the speaker unnamed", async () => {
    posted.length = 0;
    const hero = { uuid: "Token.hero", name: "Hero", actor: heroActor };
    const secret = { uuid: "Token.secret", name: "SecretEnemy", hidden: true, actor: { uuid: "Actor.secret" } };
    const modes = { builtin: "modes", modes: [{ name: "One", plan }, { name: "Two", plan }] };
    await live.postModeCard({ plan: modes, item: { name: "Cloud", uuid: "Item.c", actor: { name: "SecretTrap" } }, sourceToken: { name: "SecretTrap", hidden: true }, tokens: [hero, secret] });
    const [card] = posted;
    assert.deepEqual({ whisper: card.whisper, alias: card.speaker.alias }, { whisper: ["gm"], alias: "GM" });
});

// (Recheck 28) A refused retarget write keeps the card and its companion; a retry then replaces the companion once.
test("a refused retarget keeps the old companion; the retry rebuilds it once", async () => {
    posted.length = 0;
    const msgs = game.messages;
    const create = ChatMessage.create;
    let refuse = true;
    ChatMessage.create = async (data) => {
        const message = { id: `r${posted.length + 1}`, ...data, getFlag(id, key) { return this.flags[id][key]; }, async update(changes) { if (refuse && changes.content) return null; for (const [key, value] of Object.entries(changes)) { if (!key.includes(".")) { this[key] = value; continue; } const path = key.split("."); const last = path.pop(); path.reduce((o, k) => (o[k] ??= {}), this)[last] = value; } return this; }, async delete() { msgs.delete(this.id); } };
        posted.push(message); msgs.set(message.id, message); return message;
    };
    try {
        const lurker = { uuid: "Token.lurker", name: "Lurker", hidden: true, actor: { uuid: "Actor.lurker", name: "Lurker", level: 1 } };
        const hero = { document: { uuid: "Token.hero" }, uuid: "Token.hero", name: "Hero", actor: heroActor };
        const goblin = { document: { uuid: "Token.gob" }, uuid: "Token.gob", name: "Goblin", actor: { uuid: "Actor.gob", testUserPermission: () => false } };
        await live.postCard({ plan, item: { name: "Spit", uuid: null, level: 1 }, sourceActor: lurker.actor, sourceToken: lurker, tokens: [hero, goblin] });
        const [card, mirror] = posted;
        globalThis.fromUuid = async (uuid) => ({ "Token.hero": hero, "Token.gob": goblin })[uuid] ?? null;
        game.user.isSelf = true;
        await assert.rejects(live.asGM(card, "targets", null, { targetUuids: ["Token.hero"] }), /weren't saved/);
        assert.equal(msgs.has(mirror.id), true, "the old companion stays");
        assert.equal(posted.length, 2);
        refuse = false;
        await live.asGM(card, "targets", null, { targetUuids: ["Token.hero"] });
        assert.equal(msgs.has(mirror.id), false);
        assert.equal(posted.length, 3, "one new companion");
        assert.deepEqual(posted[2].flags[ID].saveMirror.targets.map((target) => target.id), card.flags[ID].card.targets.map((target) => target.id));
    } finally { ChatMessage.create = create; globalThis.fromUuid = async () => null; }
});
