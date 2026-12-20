// (2026-12-20, Astra's full Ability review spec 5, from its summon.mjs: two presses of a one-creature card; a boxed-in maker.)
import test from "node:test";
import assert from "node:assert/strict";

const ID = "pf2e-automatic-ability-resolution";
const hooks = {};
const made = [];
const chat = [];
const scene = { id: "scene", grid: { size: 100, distance: 5 }, dimensions: { sceneRect: { x: 0, y: 0, width: 500, height: 500 } }, createEmbeddedDocuments: async (_, documents) => { made.push(...documents); return documents.map((document, index) => ({ ...document, id: `tok${made.length}${index}` })); } };
const token = { uuid: "maker", actor: { name: "Maker", type: "npc" }, parent: scene, level: "upper", elevation: 20, x: 200, y: 200, width: 1, height: 1, name: "Maker", disposition: -1 };
scene.tokens = [token];
const item = { uuid: "item", name: "Summon", actor: token.actor };
const deleted = [];
Object.assign(globalThis, {
    Hooks: { on: (key, fn) => (hooks[key] = fn) },
    game: { user: { isGM: true }, combats: [] },
    ui: { notifications: { error() {} } },
    Actor: { create: async () => ({ id: "imp", delete: async () => deleted.push("imp"), getTokenDocument: async (options) => ({ width: 1, height: 1, toObject: () => ({ ...options, name: "Imp" }) }) }) },
    ChatMessage: { create: async (data) => chat.push(data.content ?? ""), getSpeaker: () => ({}), getWhisperRecipients: () => [] },
    foundry: { utils: { deepClone: structuredClone, mergeObject: Object.assign, setProperty() {}, escapeHTML: String } },
    fromUuid: async (uuid) => ({ maker: token, item, imp: { toObject: () => ({ name: "Imp", type: "npc" }) } })[uuid]
});
const { setUpConjure } = await import("../scripts/conjure.js");
setUpConjure({ compileItem: () => null });

function cardMessage() {
    const card = { itemName: item.name, itemUuid: "item", tokenUuid: "maker", status: "open", plan: { creatures: [{ name: "Imp", count: 1, from: { uuid: "imp" } }] }, buttons: [], lines: [] };
    const message = { getFlag: (_, key) => (key === "summonCard" ? card : null), update: async (data) => { const status = data[`flags.${ID}.summonCard.status`]; if (status) card.status = status; } };
    const press = () => { let click; hooks.renderChatMessageHTML(message, { querySelectorAll: () => [{ dataset: { summon: "use" }, addEventListener: (_, fn) => (click = fn) }] }); return click({ preventDefault() {} }); };
    return { card, press };
}

test("two presses of a one-creature summon make one, beside its maker on its Level and elevation", async () => {
    made.length = 0;
    const { card, press } = cardMessage();
    await Promise.all([press(), press()]);
    assert.equal(card.status, "used");
    assert.equal(made.length, 1);
    assert.deepEqual({ level: made[0].level, elevation: made[0].elevation, onMaker: made[0].x === token.x && made[0].y === token.y }, { level: "upper", elevation: 20, onMaker: false });
});

test("a boxed-in maker: nothing is placed on it; the GM is told", async () => {
    made.length = 0;
    chat.length = 0;
    scene.dimensions.sceneRect = { x: 200, y: 200, width: 100, height: 100 };
    const { press } = cardMessage();
    await press();
    assert.equal(made.length, 0);
    assert.deepEqual(deleted, ["imp"]);
    assert.match(chat.join(" "), /no free space/);
});

// (Recheck spec 3, from its empty.mjs: token creation returning nothing — the new actor removed, nothing counted, the GM told.)
test("token creation that returns nothing: no summon counted, the actor cleaned up", async () => {
    made.length = 0; chat.length = 0; deleted.length = 0;
    scene.dimensions.sceneRect = { x: 0, y: 0, width: 500, height: 500 };
    const original = scene.createEmbeddedDocuments;
    scene.createEmbeddedDocuments = async () => [];
    try {
        const { card, press } = cardMessage();
        await press();
        assert.equal(card.status, "used");
        assert.deepEqual(deleted, ["imp"]);
        assert.match(chat.join(" "), /couldn't be placed/);
    } finally { scene.createEmbeddedDocuments = original; }
});
