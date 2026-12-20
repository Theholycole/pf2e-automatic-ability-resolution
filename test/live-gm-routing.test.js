// (2026-12-20, Astra's batch-4 review, from its multi.mjs: a press from a GM who isn't the active one.) "Use my targets" takes the presser's
// targets, not the active GM's; an applied card keeps its own; the swallow damage card's Apply goes through the active GM, not a local queue.
import test from "node:test";
import assert from "node:assert/strict";

const ID = "pf2e-automatic-ability-resolution";
const CHANNEL = `module.${ID}`;
const token = (id) => ({ uuid: `Token.${id}`, name: id, actor: { uuid: `Actor.${id}`, name: id } });
const tokens = new Map(["active", "other", "picked"].map((id) => [`Token.${id}`, token(id)]));
const user = (id) => ({ id, name: id, isGM: true, targets: new Set([tokens.get(`Token.${id}`)]) });
const active = user("active");
const other = user("other");
const users = new Map([[active.id, active], [other.id, other]]);
users.activeGM = Object.assign(active, { isSelf: true });
users.filter = (fn) => [...users.values()].filter(fn);
let listener = null;
const answers = [];
const events = {};
const messages = new Map();
Object.assign(globalThis, {
    Hooks: { on: (key, fn) => (events[key] = fn), callAll() {} },
    ui: { notifications: { error() {}, warn() {}, info() {} } },
    game: { user: active, users, messages, modules: { get: () => ({ api: { patches: { damage: { onApply() {} } } } }) }, socket: { on: (_, fn) => (listener = fn), emit: (channel, data) => channel === CHANNEL && answers.push(data) } },
    document: { getElementById: () => true, querySelectorAll: () => [] },
    fromUuid: async (uuid) => tokens.get(uuid) ?? null,
    fromUuidSync: (uuid) => tokens.get(uuid) ?? null
});
const live = await import("../scripts/live.js");
live.setUpLivePlay({ basicActions: () => ({}) });

const effectCard = (id, status = "open") => {
    let state = { kind: "effect", status, targets: [], source: { name: "Source" }, ability: { name: "Test" }, results: [], plan: { resolution: { kind: "effect", applications: [{ recipients: "targets" }] } } };
    const card = { id, getFlag: () => state, update: async (data) => (state = data[`flags.${ID}.card`]), get state() { return state; } };
    messages.set(id, card);
    return card;
};
const pressAs = async (sender, messageId, action, data = {}) => {
    answers.length = 0;
    await listener({ type: "press", action, id: "r", messageId, data }, sender);
    return answers.at(-1);
};

test("the other GM's Use my targets: their targets, not the active GM's", async () => {
    const card = effectCard("c1");
    const answer = await pressAs("other", "c1", "targets");
    assert.equal(answer.error, null);
    assert.deepEqual(card.state.targets.map((target) => target.tokenUuid), ["Token.other"]);
});

test("targets sent with the press win; deleted ones are left out; none left is an error", async () => {
    const card = effectCard("c2");
    assert.equal((await pressAs("other", "c2", "targets", { targetUuids: ["Token.picked", "Token.gone"] })).error, null);
    assert.deepEqual(card.state.targets.map((target) => target.tokenUuid), ["Token.picked"]);
    assert.match((await pressAs("other", "c2", "targets", { targetUuids: ["Token.gone"] })).error, /aren't there any more/);
    assert.match((await pressAs("other", "c2", "targets", { targetUuids: [] })).error, /Target the creatures first/);
});

test("an applied card's targets can't change", async () => {
    const card = effectCard("c3", "applied");
    assert.match((await pressAs("other", "c3", "targets")).error, /already applied/);
    assert.deepEqual(card.state.targets, []);
});

test("a press from someone who isn't a GM is refused", async () => {
    users.set("player", { id: "player", name: "player", isGM: false, targets: new Set() });
    effectCard("c4");
    assert.match((await pressAs("player", "c4", "targets")).error, /only a GM/);
});

test("the swallow damage card's Apply runs as a GM action on the active GM, once for two presses", async () => {
    const swallow = await import("../scripts/swallow.js");
    swallow.setUpSwallow();
    let writes = 0;
    const state = { kind: "damage", actorUuid: "Actor.v", status: "open", name: "Victim" };
    const message = { id: "s1", rolls: [{}], flags: { [ID]: { swallow: state } }, async update(data) { state.status = Object.values(data)[0]; } };
    messages.set("s1", message);
    globalThis.fromUuid = async (uuid) => (uuid === "Actor.v" ? { name: "Victim", applyDamage: async () => writes++ } : tokens.get(uuid) ?? null);
    const [first, second] = await Promise.all([pressAs("other", "s1", "swallow-damage"), pressAs("other", "s1", "swallow-damage")]);
    assert.equal(writes, 1);
    assert.equal(state.status, "applied");
    assert.equal(first?.error ?? null, null);
    void second;
});

test("with no way to reach the active GM, a GM action isn't run locally", async () => {
    const saved = game.socket;
    const savedUser = game.user;
    const card = effectCard("c5");
    try {
        game.socket = null;
        game.user = other;
        users.activeGM = Object.assign(active, { isSelf: false });
        await assert.rejects(live.asGM(card, "targets", null, {}), /can't reach active/);
        assert.deepEqual(card.state.targets, []);
    } finally {
        game.socket = saved;
        game.user = savedUser;
        active.isSelf = true;
    }
});
