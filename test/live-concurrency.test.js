// (2026-12-20, Astra's ability gameplay review, from its replay.mjs: the module's own hooks and buttons over document doubles.)
// Two views of one Apply, two saves recorded at once, a missing target, hidden names on follow-ups, other levels, a roll that made nothing.
import test from "node:test";
import assert from "node:assert/strict";

const ID = "pf2e-automatic-ability-resolution";
const events = {};
const posted = [];
let hp = 50;
let available = true;
class DamageRoll {
    async evaluate() { return this; }
    async toMessage(data) { posted.push(data); }
}
const monster = { name: "Monster" };
const actor = { name: "Secret", uuid: "Actor.v", itemTypes: { effect: [{ flags: { [ID]: { swallowed: { damage: "7[acid]", byActor: "Actor.m", ability: "Engulf" } } } }] }, applyDamage: async () => { hp -= 7; } };
const token = { actor, name: "Secret", uuid: "Token.v", hidden: true };
const api = { patches: { damage: { onApply() {} } }, registry: { resolve: async () => ({ changes: [{ op: "damage", target: "t", instances: [{ type: "acid", amount: 7 }] }] }) } };
const tick = () => new Promise((resolve) => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 20; i++) await tick(); };
Object.assign(globalThis, {
    Hooks: { on: (key, fn) => (events[key] = fn), callAll() {} },
    ui: { notifications: { error() {}, warn() {} } },
    game: { user: { id: "g", isGM: true }, users: { activeGM: { id: "g", isSelf: true }, filter: (fn) => [{ id: "g", isGM: true }].filter(fn) }, modules: { get: () => ({ api }) } },
    document: { getElementById: () => true, querySelectorAll: () => [], createElement: () => ({ append(button) { this.click = button.click; }, addEventListener(_, fn) { this.click = fn; } }) },
    CONFIG: { Dice: { rolls: [DamageRoll] } },
    ChatMessage: { getSpeaker: () => ({}), create: (data) => posted.push(data) },
    fromUuidSync: () => monster,
    fromUuid: async (uuid) => (available ? (uuid === token.uuid ? token : actor) : null)
});
const root = "../scripts/";
const live = await import(root + "live.js");
const swallow = await import(root + "swallow.js");
const escape = await import(root + "escape.js");
// (Each module's own handlers, as Foundry would call them: the hooks each registered.)
swallow.setUpSwallow();
const swallowEvents = { ...events };
escape.setUpEscapes();
const escapeEvents = { ...events };
live.setUpLivePlay({ basicActions: () => ({}) });

test("a hidden swallowed creature's turn damage goes to the GMs, and two views apply it once", async () => {
    hp = 50;
    swallowEvents["pf2e.endTurn"]({ actor, token });
    await tick();
    const message = posted.at(-1);
    assert.deepEqual(message.whisper, ["g"]);
    const state = message.flags[ID].swallow;
    Object.assign(message, { rolls: [new DamageRoll()], update: async (data) => { state.status = data[`flags.${ID}.swallow.status`]; } });
    const draw = () => {
        let footer;
        swallowEvents.renderChatMessageHTML(message, { querySelector: () => null, append: (element) => (footer = element) });
        return footer.click();
    };
    await Promise.all([draw(), draw()]);
    await settle();
    assert.equal(hp, 43);
    assert.equal(state.status, "applied");
});

test("a blind GM-only Escape's ending stays as private", async () => {
    actor.items = new Map([["e", { id: "e", name: "Snare", flags: { [ID]: { escape: { dc: 18 } } } }]]);
    actor.items[Symbol.iterator] = actor.items.values;
    actor.deleteEmbeddedDocuments = async () => {};
    const before = posted.length;
    escapeEvents.createChatMessage({ actor, token, whisper: ["g"], blind: true, flags: { pf2e: { context: { options: ["action:escape"], outcome: "success", dc: { value: 18 } } } } });
    await settle();
    const ending = posted.slice(before).find((data) => /escapes/.test(data.content ?? ""));
    assert.deepEqual(ending.whisper, ["g"]);
    assert.equal(ending.blind, true);
});

test("a creature on another level at the same elevation isn't within 5 feet", () => {
    const scene = { grid: { size: 100, distance: 5 } };
    const at = (id, x, elevation, level) => ({ parent: scene, id, x, y: 0, elevation, level, _source: { x, y: 0, elevation, level }, actor: { isOfType: () => true } });
    scene.tokens = [at("origin", 0, 0, "a"), at("near", 100, 0, "a"), at("high", 100, 60, "a"), at("other", 100, 0, "b")];
    assert.deepEqual(live.tokensAround(scene.tokens[0], 5).map((entry) => entry.id), ["near"]);
});

for (const views of [1, 2]) {
    test(`Apply pressed in ${views} view(s) applies once`, async () => {
        available = true;
        hp = 50;
        let state = { kind: "effect", status: "open", targets: [{ id: "t", name: "Target", tokenUuid: "Token.v", actorUuid: "Actor.v" }], source: { name: "NPC", actorUuid: "Actor.m" }, plan: {}, ability: { name: "Acid" }, results: [] };
        const card = { getFlag: () => state, update: async (data) => (state = data[`flags.${ID}.card`]) };
        const press = () => {
            const button = { dataset: { aarAction: "apply", gmOnly: "true" }, addEventListener(_, fn) { this.click = fn; }, closest() {} };
            events.renderChatMessageHTML(card, { querySelectorAll: (key) => (key === "[data-aar-action]" ? [button] : []) });
            return button.click({ preventDefault() {} });
        };
        await Promise.all(Array.from({ length: views }, press));
        await settle();
        assert.equal(hp, 43);
        assert.equal(state.status, "applied");
        assert.deepEqual(state.results, ["Target takes 7 acid"]);
    });
}

test("a target that isn't there gets no receipt of damage", async () => {
    available = false;
    hp = 50;
    let state = { kind: "effect", status: "open", targets: [{ id: "t", name: "Target", tokenUuid: "Token.v", actorUuid: "Actor.v" }], source: { name: "NPC", actorUuid: "Actor.m" }, plan: {}, ability: { name: "Acid" }, results: [] };
    const card = { getFlag: () => state, update: async (data) => (state = data[`flags.${ID}.card`]) };
    const button = { dataset: { aarAction: "apply", gmOnly: "true" }, addEventListener(_, fn) { this.click = fn; }, closest() {} };
    events.renderChatMessageHTML(card, { querySelectorAll: (key) => (key === "[data-aar-action]" ? [button] : []) });
    await button.click({ preventDefault() {} });
    available = true;
    assert.equal(hp, 50);
    assert.equal(state.results.some((line) => /takes/.test(line)), false);
    assert.match(state.results.join(" "), /isn't there any more/);
});

test("a failed final write keeps the damage applied once, and Apply again records it", async () => {
    available = true;
    hp = 50;
    let state = { kind: "effect", status: "open", targets: [{ id: "t", name: "Target", tokenUuid: "Token.v", actorUuid: "Actor.v" }], source: { name: "NPC", actorUuid: "Actor.m" }, plan: {}, ability: { name: "Acid" }, results: [] };
    let failNext = false;
    const card = { id: "fail-card", getFlag: () => state, update: async (data) => {
        const next = data[`flags.${ID}.card`];
        if (next.status === "applied" && !failNext) { failNext = true; throw new Error("refused"); }
        state = next;
    } };
    const press = () => {
        const button = { dataset: { aarAction: "apply", gmOnly: "true" }, addEventListener(_, fn) { this.click = fn; }, closest() {} };
        events.renderChatMessageHTML(card, { querySelectorAll: (key) => (key === "[data-aar-action]" ? [button] : []) });
        return button.click({ preventDefault() {} });
    };
    await press();
    assert.equal(state.status, "applying");
    await press();
    assert.equal(hp, 43);
    assert.equal(state.status, "applied");
});

for (const overlap of [false, true]) {
    test(`two saves recorded ${overlap ? "at once" : "in turn"} both stay`, async () => {
        let state = { kind: "save", check: { kind: "save", statistic: "reflex", dc: 20 }, targets: ["a", "b"].map((id) => ({ id, name: id })), status: "open", source: { name: "NPC" }, ability: { name: "Burst" }, plan: {}, results: [] };
        game.messages = new Map([["card", { id: "card", getFlag: () => state, update: async (data) => { await tick(); state = data[`flags.${ID}.card`]; } }]]);
        for (const id of ["a", "b"]) {
            events.createChatMessage({ flags: { pf2e: { context: { identifier: `aar:card:${id}`, outcome: "failure" } } }, rolls: [{ total: 15 }] });
            if (!overlap) await settle();
        }
        await settle();
        assert.deepEqual(state.targets.map((target) => target.degree), ["failure", "failure"]);
    });
}

test("a save that made no roll gives the Roll button back", async () => {
    actor.getStatistic = () => ({ roll: async () => null });
    const pending = { status: "open", targets: [{ id: "t", name: "Hero", actorUuid: "Actor.v" }], source: { actorUuid: "Actor.m" }, ability: { name: "Burst" }, check: { kind: "save", dc: 20, statistic: "reflex" } };
    const button = { dataset: { aarAction: "roll", targetId: "t" }, closest() {}, addEventListener(_, fn) { this.click = fn; } };
    events.renderChatMessageHTML({ id: "m", getFlag: () => pending }, { querySelectorAll: (key) => (key === "[data-aar-action]" ? [button] : []) });
    await button.click({ preventDefault() {} });
    assert.equal(button.disabled, false);
});
