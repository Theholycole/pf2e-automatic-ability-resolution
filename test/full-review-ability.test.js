// (2026-12-20, Astra's full Ability review: exact grants, private audiences, one press at a time.) The module's own hooks over document doubles.
import test from "node:test";
import assert from "node:assert/strict";

const ID = "pf2e-automatic-ability-resolution";
const hooks = {};
const posts = [];
const refs = new Map();
const tick = () => new Promise((resolve) => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 20; i++) await tick(); };
const gm = { id: "gm", isGM: true, isSelf: true };
// (The scene this GM is viewing — a Strike is aimed only at a token drawn on it.)
const viewing = { id: "viewing" };
globalThis.canvas = { scene: viewing };
const drawn = (doc) => Object.assign(doc, { parent: viewing, object: { setTarget(on) { game.user.targets = new Set(on ? [{ document: doc }] : []); } } });
Object.assign(globalThis, {
    Hooks: { on: (key, fn) => (hooks[key] = fn), callAll() {} },
    ui: { notifications: { error() {}, warn() {}, info() {} } },
    foundry: { utils: { deepClone: structuredClone } },
    PointerEvent: class {},
    game: { user: { ...gm, targets: new Set(), settings: {} }, users: { activeGM: gm, filter: (fn) => [gm].filter(fn) }, messages: new Map(), modules: { get: () => null }, time: { worldTime: 0 } },
    document: { querySelectorAll: () => [], getElementById: () => true },
    ChatMessage: { create: async (data) => { posts.push(data); return { id: `m${posts.length}`, ...data }; }, getSpeaker: () => ({ alias: "named" }), getWhisperRecipients: () => [gm] },
    fromUuid: async (uuid) => refs.get(uuid) ?? null
});
const root = "../scripts/";
const { setUpRecurring } = await import(root + "recurring.js");
setUpRecurring();
const recurringHooks = { ...hooks };
const { setUpHazards } = await import(root + "hazards.js");
setUpHazards({ compileItem: () => null });
const hazardRender = hooks.renderChatMessageHTML;
const { setUpReactions } = await import(root + "reactions.js");
setUpReactions({ compileItem: () => null });
const reactionRender = hooks.renderChatMessageHTML;
const { setUpEscapes } = await import(root + "escape.js");
setUpEscapes();
const escapeCreate = hooks.createChatMessage;

test("a recurring save on a hidden creature: whispered, unnamed speaker; the end removes only the condition it tracks", async () => {
    posts.length = 0;
    const removed = [];
    const conditions = ["owned", "independent"].map((id, i) => ({ id, slug: "slowed", active: !i, value: 1 }));
    const tracker = { name: "Oil", id: "tracker", flags: { [ID]: { saveEnds: { mode: "escalate", save: "fortitude", dc: 25, condition: "slowed", conditionId: "owned", what: "Slowed", escalate: { criticalSuccess: "end" } } } }, async update(data) { for (const [key, value] of Object.entries(data)) if (key.endsWith("lastCard")) this.flags[ID].saveEnds.lastCard = value; }, delete: async () => { victim.items.delete("tracker"); } };
    const victim = { uuid: "v", name: "Secret", items: new Map([["tracker", tracker]]), itemTypes: { effect: [tracker], condition: conditions }, deleteEmbeddedDocuments: async (_, ids) => removed.push(...ids) };
    const hidden = { uuid: "t", actor: victim, hidden: true, name: "Secret" };
    refs.set("v", victim); refs.set("t", hidden);
    recurringHooks["pf2e.endTurn"]({ actor: victim, token: hidden });
    await settle();
    assert.equal(posts[0].speaker.alias, "GM");
    assert.deepEqual(posts[0].whisper, ["gm"]);
    assert.equal(tracker.flags[ID].saveEnds.lastCard, "m1");
    const card = { ...posts[0], id: "m1", update: async () => {} };
    game.messages.set("m1", card);
    recurringHooks.createChatMessage({ flags: { pf2e: { context: { identifier: "aar-recurring:m1", outcome: "criticalSuccess" } } } });
    await settle();
    assert.deepEqual(removed, ["owned"]);
    game.messages.delete("m1");
});

test("a hazard: a second prompt after it fired, and a prompt from before a Reset, fire nothing", async () => {
    let rolls = 0;
    const hazard = { name: "Trap", flags: { [ID]: { hazard: { status: "armed", generation: 0 } } }, actor: { itemTypes: { action: [] }, system: { actions: [{ label: "Dart", variants: [{ roll: async () => ++rolls }] }] } }, async update(data) { this.flags[ID].hazard = Object.values(data)[0]; } };
    refs.set("trap", hazard); refs.set("hero", drawn({ name: "Hero", uuid: "hero" }));
    const press = async (generation) => {
        const message = { id: `p${generation}`, flags: { [ID]: { hazard: { card: "prompt", generation, status: "open", hazard: { name: "Trap", tokenUuid: "trap" }, creature: { name: "Hero", tokenUuid: "hero" } } } }, async update(data) { const value = data[`flags.${ID}.hazard`]; if (value) this.flags[ID].hazard = value; } };
        let click;
        hazardRender(message, { querySelectorAll: () => [{ dataset: { aarHazard: "fire" }, addEventListener: (_, fn) => (click = fn) }] });
        await click();
        return message.flags[ID].hazard.status;
    };
    assert.equal(await press(0), "used");
    assert.equal(await press(0), "stale");
    hazard.flags[ID].hazard = { status: "armed", generation: 1 };
    assert.equal(await press(0), "stale");
    assert.equal(rolls, 1);
});

test("a reaction: two presses of one offer roll once; a missing trigger creature rolls nothing and spends nothing", async () => {
    let rolls = 0, spent = 0;
    const monster = { itemTypes: { effect: [] }, hasCondition: () => false, system: { actions: [{ slug: "bite", label: "Bite", variants: [{ roll: async () => { rolls++; return { total: 26 }; } }] }] }, createEmbeddedDocuments: async () => spent++ };
    refs.set("monster", { actor: monster }); refs.set("near", drawn({ uuid: "near" }));
    const offer = (target) => {
        const message = { id: `o${target}`, flags: { [ID]: { reaction: { monster: { name: "Ogre", tokenUuid: "monster" }, target: { name: target, tokenUuid: target }, status: "open", kind: "strike", ability: { name: "Reactive Strike" } } } }, async update(data) { const value = data[`flags.${ID}.reaction`]; if (value) this.flags[ID].reaction = value; } };
        const press = () => { let click; reactionRender(message, { querySelectorAll: () => [{ dataset: { aarReaction: "use", slug: "bite" }, addEventListener: (_, fn) => (click = fn) }] }); return click(); };
        return { message, press };
    };
    const one = offer("near");
    await Promise.all([one.press(), one.press()]);
    assert.deepEqual({ rolls, spent }, { rolls: 1, spent: 1 });
    const lost = offer("lost");
    await lost.press();
    assert.deepEqual({ rolls, spent, status: lost.message.flags[ID].reaction.status }, { rolls: 1, spent: 1, status: "open" });
});

test("an Escape that beats two restraints from different sources ends neither and asks the GM", async () => {
    posts.length = 0;
    const deleted = [];
    const item = (id, origin) => ({ id, name: id, flags: { [ID]: { escape: { dc: 18 } } }, system: { context: { origin: { item: origin } } } });
    const items = [item("net", "Item.net"), item("vine", "Item.vine")];
    const actor = { name: "Hero", items: Object.assign(items, { has: (id) => items.some((entry) => entry.id === id), get: (id) => items.find((entry) => entry.id === id) }), deleteEmbeddedDocuments: async (_, ids) => deleted.push(...ids) };
    escapeCreate({ actor, flags: { pf2e: { context: { options: ["action:escape"], outcome: "success", dc: { value: 18 } } } }, rolls: [{ total: 25, dice: [] }], whisper: [] });
    await settle();
    assert.deepEqual(deleted, []);
    assert.match(posts.at(-1).content, /from which/);
});

test("an open card buried under 150 other messages is still found by what it's for", async () => {
    const { openCard } = await import(root + "outstanding.js");
    const contents = [{ id: "old", flags: { [ID]: { hazard: { card: "prompt", status: "open", hazard: { tokenUuid: "trap" } } } } }, ...Array.from({ length: 150 }, (_, index) => ({ id: `chat${index}`, flags: {} }))];
    const saved = game.messages;
    game.messages = { contents };
    try {
        assert.equal(openCard((flags) => flags.hazard?.status === "open" && flags.hazard.hazard.tokenUuid === "trap")?.id, "old");
        assert.equal(openCard((flags) => flags.hazard?.hazard?.tokenUuid === "other"), null);
    } finally { game.messages = saved; }
});

test("Escape: two restraints of the same name from different actors, no restraint ids — neither ended, the GM asked", async () => {
    posts.length = 0;
    const deleted = [];
    const item = (id, source) => ({ id, name: "Snare: −10 to Speed", flags: { [ID]: { modifier: { selector: "speed", source }, escape: { dc: 18 } } } });
    const items = [item("first", "Actor.a"), item("second", "Actor.b")];
    const actor = { name: "Hero", items: Object.assign(items, { has: (id) => items.some((entry) => entry.id === id), get: (id) => items.find((entry) => entry.id === id) }), deleteEmbeddedDocuments: async (_, ids) => deleted.push(...ids) };
    escapeCreate({ actor, flags: { pf2e: { context: { options: ["action:escape"], outcome: "success", dc: { value: 18 } } } }, rolls: [{ total: 25, dice: [] }], whisper: [] });
    await settle();
    assert.deepEqual(deleted, []);
    assert.match(posts.at(-1).content, /from which/);
});

test("Escape: the effects of one restraint (one application id) end together", async () => {
    const deleted = [];
    const item = (id) => ({ id, name: id, flags: { [ID]: { escape: { dc: 18, restraint: "card1:x" } } } });
    const items = [item("speed"), item("grabbed")];
    const actor = { name: "Hero", items: Object.assign(items, { has: (id) => items.some((entry) => entry.id === id), get: (id) => items.find((entry) => entry.id === id) }), deleteEmbeddedDocuments: async (_, ids) => deleted.push(...ids) };
    escapeCreate({ actor, flags: { pf2e: { context: { options: ["action:escape"], outcome: "success", dc: { value: 18 } } } }, rolls: [{ total: 25, dice: [] }], whisper: [] });
    await settle();
    assert.deepEqual(deleted.sort(), ["grabbed", "speed"]);
});

test("a reaction offer from an earlier round: closed, nothing rolled or spent", async () => {
    let rolls = 0, spent = 0;
    const monster = { itemTypes: { effect: [] }, hasCondition: () => false, system: { actions: [{ slug: "bite", label: "Bite", variants: [{ roll: async () => { rolls++; return { total: 26 }; } }] }] }, createEmbeddedDocuments: async () => spent++ };
    refs.set("monster2", { actor: monster }); refs.set("near2", { object: { setTarget() {} } });
    game.combat = { id: "c1", started: true, round: 3 };
    const message = { id: "stale", flags: { [ID]: { reaction: { monster: { name: "Ogre", tokenUuid: "monster2" }, target: { name: "near2", tokenUuid: "near2" }, status: "open", kind: "strike", window: { combatId: "c1", round: 2 }, ability: { name: "Reactive Strike" } } } }, async update(data) { const value = data[`flags.${ID}.reaction`]; if (value) this.flags[ID].reaction = value; } };
    let click;
    reactionRender(message, { querySelectorAll: () => [{ dataset: { aarReaction: "use", slug: "bite" }, addEventListener: (_, fn) => (click = fn) }] });
    await click();
    delete game.combat;
    assert.deepEqual({ rolls, spent, status: message.flags[ID].reaction.status }, { rolls: 0, spent: 0, status: "declined" });
});

test("another GM's untargeted Strike press: its own one target on this scene, or refused — never this client's selection", async () => {
    let rolls = 0, spent = 0;
    const monster = { itemTypes: { effect: [] }, hasCondition: () => false, system: { actions: [{ slug: "bite", label: "Bite", variants: [{ roll: async () => { rolls++; return { total: 26 }; } }] }] }, createEmbeddedDocuments: async () => spent++ };
    refs.set("monster3", { actor: monster });
    const scene = { id: "here" };
    globalThis.canvas = { scene };
    const mine = { uuid: "mine", parent: scene, object: { setTarget() {} } };
    const intended = { uuid: "intended", name: "Intended", parent: scene, object: { setTarget(on) { game.user.targets = new Set(on ? [{ document: intended }] : []); } } };
    refs.set("intended", intended); refs.set("offscene", { uuid: "offscene", name: "Far", parent: { id: "elsewhere" }, object: { setTarget() {} } });
    const { registerGMWork } = await import(root + "live.js");
    void registerGMWork;
    const press = async (targetUuids) => {
        game.user.targets = new Set([{ document: mine }]);
        const message = { id: `r${Math.random()}`, flags: { [ID]: { reaction: { monster: { name: "Ogre", tokenUuid: "monster3", actorUuid: "monster3" }, target: null, status: "open", kind: "strike", ability: { name: "Reactive Strike" } } } }, async update(data) { const value = data[`flags.${ID}.reaction`]; if (value) this.flags[ID].reaction = value; } };
        const live = await import(root + "live.js");
        // (As the work listener runs it for GM2.)
        const run = live.__gmWorkForTests?.("reaction");
        if (!run) return "no hook";
        return run(message, { action: "use", slug: "bite", targetUuids, fromUser: "gm2" }).then(() => message.flags[ID].reaction.status, (error) => error.message);
    };
    const results = [await press([]), await press(["gone"]), await press(["offscene"]), await press(["intended"])];
    globalThis.canvas = { scene: viewing };
    assert.match(results[0], /Target a creature/);
    assert.match(results[1], /Target a creature/);
    assert.match(results[2], /isn't on the scene/);
    assert.equal(results[3], "used");
    assert.deepEqual({ rolls, spent }, { rolls: 1, spent: 1 });
});

test("a hazard whose only Strike roll is cancelled: still armed, the prompt open, nothing spent", async () => {
    const hazard = { name: "Snap", flags: { [ID]: { hazard: { status: "armed", generation: 0 } } }, actor: { itemTypes: { action: [] }, system: { actions: [{ label: "Dart", variants: [{ roll: async () => null }] }] } }, async update(data) { this.flags[ID].hazard = Object.values(data)[0]; } };
    refs.set("snap", hazard); refs.set("hero2", drawn({ name: "Hero", uuid: "hero2" }));
    const message = { id: "pc", flags: { [ID]: { hazard: { card: "prompt", generation: 0, status: "open", hazard: { name: "Snap", tokenUuid: "snap" }, creature: { name: "Hero", tokenUuid: "hero2" } } } }, async update(data) { const value = data[`flags.${ID}.hazard`]; if (value) this.flags[ID].hazard = value; } };
    let click;
    hazardRender(message, { querySelectorAll: () => [{ dataset: { aarHazard: "fire" }, addEventListener: (_, fn) => (click = fn) }] });
    await click();
    assert.equal(hazard.flags[ID].hazard.status, "armed");
    assert.equal(message.flags[ID].hazard.status, "open");
});

test("a turn volley cancelled partway: the next press rolls only the creature left; a finished volley clears it", async () => {
    const order = [];
    let calls = 0;
    const trap = { name: "Volley", flags: { [ID]: { hazard: { status: "active" } } }, actor: { itemTypes: { action: [] }, system: { actions: [{ label: "Dart", slug: "dart", variants: [{ roll: async () => { calls++; order.push([...game.user.targets][0]?.document?.name); return calls === 2 ? null : { total: 15 }; } }] }] } }, async update() {} };
    refs.set("volley", trap);
    const a = drawn({ name: "VA", uuid: "va" }), b = drawn({ name: "VB", uuid: "vb" });
    refs.set("va", a); refs.set("vb", b);
    game.user.targets = new Set([{ document: a }, { document: b }]);
    const message = { id: "vm", flags: { [ID]: { hazard: { card: "turn", status: "open", hazard: { name: "Volley", tokenUuid: "volley" }, targets: [], strikes: [{ slug: "dart", label: "Dart" }] } } }, async update(data) { const value = data[`flags.${ID}.hazard`]; if (value) this.flags[ID].hazard = value; } };
    game.messages.set?.("vm", message);
    let click;
    hazardRender(message, { querySelectorAll: () => [{ dataset: { aarHazard: "strike", slug: "dart" }, addEventListener: (_, fn) => (click = fn) }] });
    await click();
    game.user.targets = new Set([{ document: a }, { document: b }]);
    await click();
    assert.deepEqual(order, ["VA", "VB", "VB"]);
    assert.equal(message.flags[ID].hazard.partial, null);
    assert.match(message.flags[ID].hazard.result, /Dart at VA, VB/);
});

test("a resumed volley rolls its own creature left, not a newly selected one; End that volley closes it", async () => {
    const order = [];
    let calls = 0;
    const trap = { name: "Volley2", flags: { [ID]: { hazard: { status: "active" } } }, actor: { itemTypes: { action: [] }, system: { actions: [{ label: "Dart", slug: "dart", variants: [{ roll: async () => { calls++; order.push([...game.user.targets][0]?.document?.name); return calls === 2 ? null : { total: 15 }; } }] }] } }, async update() {} };
    refs.set("volley2", trap);
    const a = drawn({ name: "WA", uuid: "wa" }), b = drawn({ name: "WB", uuid: "wb" }), c = drawn({ name: "WC", uuid: "wc" });
    for (const doc of [a, b, c]) refs.set(doc.uuid, doc);
    const message = { id: "wm", flags: { [ID]: { hazard: { card: "turn", status: "open", hazard: { name: "Volley2", tokenUuid: "volley2" }, targets: [], strikes: [{ slug: "dart", label: "Dart" }] } } }, async update(data) { const value = data[`flags.${ID}.hazard`]; if (value) this.flags[ID].hazard = value; if (data.content) this.content = data.content; } };
    let click;
    hazardRender(message, { querySelectorAll: () => [{ dataset: { aarHazard: "strike", slug: "dart" }, addEventListener: (_, fn) => (click = fn) }] });
    game.user.targets = new Set([{ document: a }, { document: b }]);
    await click();
    assert.match(message.content, /End that volley/);
    game.user.targets = new Set([{ document: c }]);
    await click();
    assert.deepEqual(order, ["WA", "WB", "WB"]);
});
