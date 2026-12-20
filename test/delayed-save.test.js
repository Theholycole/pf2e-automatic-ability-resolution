// (2026-12-20, Astra's save-card audit: the linnorm's drain at the start of its next turn.) A note Effect flagged delayedSave: one card at its
// source's turn start, none again; the degree's condition, then the note gone; a gated one the GM can turn down.
import test from "node:test";
import assert from "node:assert/strict";

const ID = "pf2e-automatic-ability-resolution";
const hooks = {};
const posts = [];
const tick = () => new Promise((resolve) => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 20; i++) await tick(); };
const gm = { id: "gm", isGM: true, isSelf: true };
Object.assign(globalThis, {
    Hooks: { on: (key, fn) => (hooks[key] = fn) },
    ui: { notifications: { warn() {}, error() {} } },
    document: { querySelectorAll: () => [] },
    game: { user: gm, users: { activeGM: gm, filter: (fn) => [gm].filter(fn) }, messages: new Map(), combat: null, pf2e: { ConditionManager: { updateConditionValue: async () => {} } } },
    ChatMessage: { create: async (data) => { const message = { id: `m${posts.length + 1}`, ...data, async update(changes) { const value = changes[`flags.${ID}.recurring`]; if (value) this.flags[ID].recurring = value; } }; posts.push(message); game.messages.set(message.id, message); return message; }, getSpeaker: () => ({}) }
});
const { setUpRecurring } = await import("../scripts/recurring.js");
setUpRecurring();

function victim(gate = null) {
    const conditions = [];
    const effect = { id: "note", name: "Breath", flags: { [ID]: { ability: "Breath Weapon", delayedSave: { source: "Actor.linnorm", save: "fortitude", dc: 40, conditions: { failure: { slug: "drained", value: 1 }, criticalFailure: { slug: "drained", value: 2 } }, ...(gate ? { gate } : {}) } } }, async update(changes) { for (const [key, value] of Object.entries(changes)) if (key.endsWith("lastCard")) this.flags[ID].delayedSave.lastCard = value; }, async delete() { items.delete("note"); } };
    const items = new Map([["note", effect]]);
    const actor = { uuid: "Actor.hero", name: "Hero", items, itemTypes: { get effect() { return [...items.values()]; }, condition: conditions }, isDead: false, async increaseCondition(slug, { value } = {}) { conditions.push({ slug, value }); } };
    return { actor, effect, conditions };
}

test("at the linnorm's next turn start: one card; a failure drains 1 and the note goes; a second start posts none", async () => {
    posts.length = 0;
    const { actor, conditions, effect } = victim();
    globalThis.fromUuid = async (uuid) => (uuid === "Actor.hero" ? actor : null);
    const combat = { combatants: [{ actor, token: { uuid: "Token.hero", name: "Hero" } }] };
    const linnorm = { actor: { uuid: "Actor.linnorm", itemTypes: { effect: [] } }, parent: combat };
    hooks["pf2e.startTurn"](linnorm);
    await settle();
    assert.equal(posts.length, 1);
    assert.equal(effect.flags[ID].delayedSave.lastCard, "m1");
    hooks["pf2e.startTurn"](linnorm);
    await settle();
    assert.equal(posts.length, 1, "not posted again");
    hooks.createChatMessage({ flags: { pf2e: { context: { identifier: "aar-recurring:m1", outcome: "failure" } } } });
    await settle();
    assert.deepEqual(conditions, [{ slug: "drained", value: 1 }]);
    assert.equal(actor.items.has("note"), false);
});

test("a gated one (the text named another save): the GM's no ends it with no save", async () => {
    posts.length = 0;
    const { actor } = victim("the GM confirms it qualifies");
    globalThis.fromUuid = async (uuid) => (uuid === "Actor.hero" ? actor : null);
    hooks["pf2e.startTurn"]({ actor: { uuid: "Actor.linnorm", itemTypes: { effect: [] } }, parent: { combatants: [{ actor, token: null }] } });
    await settle();
    assert.equal(posts[0].flags[ID].recurring.status, "gate");
    let click;
    hooks.renderChatMessageHTML(posts[0], { querySelectorAll: () => [{ dataset: { aarRecurring: "no" }, addEventListener: (_, fn) => (click = fn) }] });
    await click();
    await settle();
    assert.equal(actor.items.has("note"), false);
    assert.match(posts[0].flags[ID].recurring.result, /doesn't qualify/);
});

// (First save review: a card not made lets its claim go — the next turn start makes it; a lost id write finds the card made, not a second.)
test("a card not made, then made; a lost id write: one card, its roll still drains", async () => {
    for (const fault of ["post", "id"]) {
        posts.length = 0; game.messages.clear();
        const { actor, conditions, effect } = victim();
        globalThis.fromUuid = async (uuid) => (uuid === "Actor.hero" ? actor : null);
        const write = effect.update.bind(effect);
        effect.update = async (changes) => (fault === "id" && Object.values(changes)[0] === "m1" ? null : write(changes));
        const create = ChatMessage.create;
        if (fault === "post") ChatMessage.create = async () => null;
        const start = () => hooks["pf2e.startTurn"]({ actor: { uuid: "Actor.linnorm", itemTypes: { effect: [] } }, parent: { combatants: [{ actor, token: null }] } });
        start(); await settle();
        ChatMessage.create = create;
        start(); await settle();
        assert.equal(posts.length, 1, fault);
        hooks.createChatMessage({ flags: { pf2e: { context: { identifier: "aar-recurring:m1", outcome: "failure" } } } });
        await settle();
        assert.deepEqual(conditions, [{ slug: "drained", value: 1 }], fault);
        assert.equal(actor.items.has("note"), false, fault);
    }
});
