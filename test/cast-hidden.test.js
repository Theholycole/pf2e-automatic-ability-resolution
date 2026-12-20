// (Recheck 25) A hidden caster's cast card: the GMs' alone, unnamed; Cast then asks PF2e for a GM-only spell post.
import test from "node:test";
import assert from "node:assert/strict";

const posted = [];
const casts = [];
const users = [{ id: "gm", isGM: true }, { id: "player", isGM: false }];
Object.assign(globalThis, {
    Hooks: { on() {}, callAll() {} },
    ui: { notifications: { error() {}, warn() {} } },
    game: { user: users[0], users: Object.assign(users, { activeGM: users[0] }), modules: { get: () => null }, messages: new Map(), packs: { get: () => null } },
    document: { getElementById: () => true, querySelectorAll: () => [] },
    foundry: { utils: { deepClone: structuredClone, setProperty: (object, path, value) => { const keys = path.split("."); const last = keys.pop(); keys.reduce((o, k) => (o[k] ??= {}), object)[last] = value; } } },
    ChatMessage: { getWhisperRecipients: () => [users[0]], getSpeaker: () => ({ alias: "Verthok" }), create: async (data) => { const message = { id: `m${posted.length + 1}`, ...data, getFlag(id, key) { return this.flags[id][key]; }, async update(changes) { Object.assign(this, { updated: changes }); return this; } }; posted.push(message); game.messages.set(message.id, message); return message; } },
    fromUuidSync: () => null
});
users[0].isSelf = true;
const spellSource = { name: "Fear", system: { level: { value: 1 }, traits: { value: [] } } };
const entry = { id: "e1", flags: { "pf2e-automatic-ability-resolution": { abilityCast: "Item.glare" } }, system: { spelldc: { dc: 29, value: 19 } }, cast: async (spell, options) => casts.push(options) };
const spell = { id: "s1", system: { location: { value: "e1", heightenedLevel: 3 } }, flags: { "pf2e-automatic-ability-resolution": { abilityCast: "Compendium.pf2e.spells-srd.Item.fear" } } };
const actor = { uuid: "Actor.v", name: "Verthok", type: "npc", itemTypes: { spell: [spell], spellcastingEntry: [entry], action: [] }, items: { get: (id) => (id === "e1" ? entry : spell) } };
globalThis.fromUuid = async (uuid) => (uuid === "Actor.v" ? actor : uuid.includes("spells-srd") ? { toObject: () => structuredClone(spellSource) } : null);
const live = await import("../scripts/live.js");

test("Mask's Glare from a hidden token: cast card whispered to the GMs, speaker GM; Cast passes messageMode gm to PF2e", async () => {
    const plan = { builtin: "cast-spell", source: { name: "Mask's Glare" }, spell: { uuid: "Compendium.pf2e.spells-srd.Item.fear", name: "Fear" }, rank: 3, dc: 29, attack: null, tradition: null, self: false, notes: [] };
    const token = { uuid: "Token.v", name: "Verthok", hidden: true, actor };
    await live.playAbility({ name: "Mask's Glare", uuid: "Item.glare", actor, system: {} }, plan, token, []);
    const card = posted.at(-1);
    assert.deepEqual([card.whisper, card.speaker.alias], [["gm"], "GM"]);
    await live.asGM(card, "cast", null, {});
    assert.equal(casts.at(-1)?.messageMode, "gm");
});

test("a visible caster: public card, PF2e's normal post", async () => {
    posted.length = 0;
    const plan = { builtin: "cast-spell", source: { name: "Mask's Glare" }, spell: { uuid: "Compendium.pf2e.spells-srd.Item.fear", name: "Fear" }, rank: 3, dc: 29, attack: null, tradition: null, self: false, notes: [] };
    const token = { uuid: "Token.v", name: "Verthok", hidden: false, actor };
    await live.playAbility({ name: "Mask's Glare", uuid: "Item.glare", actor, system: {} }, plan, token, []);
    const card = posted.at(-1);
    assert.equal(card.whisper, undefined);
    await live.asGM(card, "cast", null, {});
    assert.equal(casts.at(-1)?.messageMode, undefined);
});

// (Recheck 26) Visible when posted, hidden before Cast: PF2e's post GM-only, the receipt whispered and unnamed in the same update.
test("Mask's Glare posted visible, its token hidden before Cast: messageMode gm, the receipt the GMs' with speaker GM", async () => {
    posted.length = 0;
    const plan = { builtin: "cast-spell", source: { name: "Mask's Glare" }, spell: { uuid: "Compendium.pf2e.spells-srd.Item.fear", name: "Fear" }, rank: 3, dc: 29, attack: null, tradition: null, self: false, notes: [] };
    const token = { uuid: "Scene.s.Token.later", name: "Verthok", hidden: false, actor };
    const lookup = globalThis.fromUuid;
    globalThis.fromUuid = async (uuid) => (uuid === token.uuid ? token : lookup(uuid));
    try {
        await live.playAbility({ name: "Mask's Glare", uuid: "Item.glare", actor, system: {} }, plan, token, []);
        const card = posted.at(-1);
        assert.equal(card.whisper, undefined);
        token.hidden = true;
        await live.asGM(card, "cast", null, {});
        assert.equal(casts.at(-1)?.messageMode, "gm");
        assert.deepEqual([card.updated.whisper, card.updated.speaker?.alias], [["gm"], "GM"]);
    } finally { globalThis.fromUuid = lookup; }
});
