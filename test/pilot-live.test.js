// (2026-12-20, Astra's recheck 7, from its pilot.mjs) Medic! and Luminous Pattern at the table: one adjacent creature, checked again at
// Apply; a second open card refused once the first's immunity is on; no immunity without Hit Points gained; everyone in the emanation.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const ID = "pf2e-automatic-ability-resolution";
const posted = [];
const gm = { id: "gm", isGM: true, isSelf: true };
const users = Object.assign([gm], { activeGM: gm });
const warned = [];
Object.assign(globalThis, {
    Hooks: { on() {}, callAll() {} },
    ui: { notifications: { error() {}, warn: (text) => warned.push(text) } },
    game: { user: gm, users, modules: { get: () => null }, messages: new Map(), time: { worldTime: 100 } },
    document: { getElementById: () => true, querySelectorAll: () => [] },
    ChatMessage: { getSpeaker: ({ actor }) => ({ alias: actor?.name }), getWhisperRecipients: () => [gm] },
    fromUuidSync: () => null
});
ChatMessage.create = async (data) => { const m = { id: `m${posted.length}`, ...data, getFlag(id, k) { return this.flags[id][k]; }, async update(d) { if (d[`flags.${ID}.card`]) this.flags[ID].card = d[`flags.${ID}.card`]; return this; } }; posted.push(m); game.messages.set(m.id, m); return m; };
globalThis.Roll = class { async evaluate() { return { total: 30 }; } };
globalThis.foundry = { utils: { deepClone: structuredClone } };
const live = await import("../scripts/live.js");
const { compileAbility } = await import("../src/compiler/index.js");
const { resolveSave } = await import("../../pf2e-resolution-core/src/families/save.js");
game.modules.get = () => ({ api: { registry: { resolve: resolveSave } } });
const texts = JSON.parse(fs.readFileSync(new URL("./fixtures/multi-save.json", import.meta.url)));
const build = (id) => { const t = texts[id]; return compileAbility({ type: "action", name: t.name, system: { slug: null, actionType: { value: t.type }, actions: { value: t.actions }, traits: { value: t.traits }, description: { value: t.html } } }); };
const scene = { uuid: "Scene.test", grid: { size: 100, distance: 5 } };
function token(name, x) {
    const hp = { value: 1, max: 50 }; const effect = [];
    const actor = { uuid: `Actor.${name}`, name, isOfType: () => true, getCondition: (slug) => (slug === "frightened" && actor.frightened ? { value: actor.frightened } : null), system: { attributes: { hp } }, itemTypes: { condition: [], effect }, statuses: new Set(), async update(p) { hp.value = p["system.attributes.hp.value"]; }, async createEmbeddedDocuments(_, es) { effect.push(...es); return es; } };
    return { id: name, uuid: `Token.${name}`, name, parent: scene, x, y: 0, width: 1, height: 1, elevation: 0, actor };
}
const src = token("Guardian", 0), ally = token("Ally", 100), far = token("Far", 1200), bog = token("Bog", 0);
bog.y = 100; bog.actor.system.traits = { value: ["boggard"] };
const inside = token("Inside", 0);
scene.tokens = [src, ally, far, bog];
globalThis.canvas = { scene };
globalThis.fromUuid = async (u) => [...scene.tokens, ...scene.tokens.map((t) => t.actor)].find((t) => t.uuid === u);
const play = (id, targets) => live.playAbility({ name: texts[id].name, actor: src.actor, uuid: null, system: { description: { value: texts[id].html } } }, build(id), src, targets);
const reset = () => { ally.x = 100; ally.actor.system.attributes.hp.value = 1; ally.actor.itemTypes.effect.length = 0; };

test("Luminous Pattern: everyone within 20 feet, not the GM's targets, on posting and on retarget", async () => {
    reset(); const count = posted.length;
    await play(530, [far]);
    assert.deepEqual(posted[count].flags[ID].card.targets.map((t) => t.name), ["Ally", "Bog"]);
    await live.asGM(posted[count], "targets", null, { targetUuids: ["Token.Far"] });
    assert.deepEqual(posted[count].flags[ID].card.targets.map((t) => t.name), ["Ally", "Bog"], "Use my targets refreshes from the source");
});

test("Medic!: two targets or a far one refused; one that moves away before Apply isn't healed", async () => {
    reset(); const count = posted.length;
    await play(228, [ally, far]);
    await play(228, [far]);
    assert.equal(posted.length, count);
    await play(228, [ally]);
    ally.x = 1200;
    await live.asGM(posted[count], "apply");
    assert.equal(ally.actor.system.attributes.hp.value, 1);
    assert.equal(ally.actor.itemTypes.effect.length, 0);
    await assert.rejects(live.asGM(posted[count], "targets", null, { targetUuids: ["Token.Far"] }));
});

test("Medic!: a second open card finds the first's immunity; at full Hit Points no immunity is granted", async () => {
    reset(); const count = posted.length;
    await play(228, [ally]); await play(228, [ally]);
    await Promise.all([live.asGM(posted[count], "apply"), live.asGM(posted[count + 1], "apply")]);
    assert.equal(ally.actor.system.attributes.hp.value, 31);
    assert.equal(ally.actor.itemTypes.effect.length, 1);
    reset(); ally.actor.system.attributes.hp.value = 50; const next = posted.length;
    await play(228, [ally]);
    await live.asGM(posted[next], "apply");
    assert.equal(ally.actor.itemTypes.effect.length, 0);
});

test("Medic! from the sheet: the user's targets as Foundry keeps them, a Set", async () => {
    reset(); const count = posted.length;
    game.user.targets = new Set([ally]);
    try { await play228FromSheet(); } finally { game.user.targets = new Set(); }
    assert.equal(posted[count]?.flags[ID].card.targets[0].name, "Ally");
});
const play228FromSheet = () => live.playAbility({ name: texts[228].name, actor: src.actor, uuid: null, system: { description: { value: texts[228].html } } }, build(228), src);

test("Destructive Croak: non-boggards within 15 feet whatever is targeted; frightened adds to the one sonic hit; retarget keeps the boggard out", async () => {
    reset(); const count = posted.length;
    ally.actor.frightened = 2;
    const damage = [];
    const original = live.applyChange;
    try {
        await play(541, [far]);
        const card = posted[count];
        assert.deepEqual(card.flags[ID].card.targets.map((t) => t.name), ["Ally"]);
        assert.match(card.flags[ID].card.warning, /Bog left out \(boggard\)/);
        assert.equal((card.flags[ID].card.warning.match(/twice its frightened value/g) ?? []).length, 1);
        await live.asGM(card, "targets", null, { targetUuids: ["Token.Bog", "Token.Far"] });
        assert.deepEqual(card.flags[ID].card.targets.map((t) => t.name), ["Ally"]);
    } finally { ally.actor.frightened = 0; void original; void damage; }
});

test("Blood Draining Bites: only the creatures in the swarm's space", async () => {
    reset(); scene.tokens.push(inside); const count = posted.length;
    try {
        await play(528, [far]);
        assert.deepEqual(posted[count].flags[ID].card.targets.map((t) => t.name).sort(), ["Inside"]);
    } finally { scene.tokens.pop(); }
});

test("Umbral Veil: with no melee hit just before, nothing is posted", async () => {
    reset(); const count = posted.length;
    await play(534, [far]);
    assert.equal(posted.length, count);
});

test("a fixed area whose source has gone: Refresh area refuses rather than taking the GM's targets", async () => {
    reset(); const count = posted.length;
    await play(530, []);
    const card = posted[count];
    assert.match(card.content, /Refresh area/);
    const at = scene.tokens.indexOf(src); scene.tokens.splice(at, 1);
    try { await assert.rejects(live.asGM(card, "targets", null, { targetUuids: ["Token.Far"] }), /isn't on the scene any more/); }
    finally { scene.tokens.splice(at, 0, src); }
    assert.deepEqual(card.flags[ID].card.targets.map((t) => t.name), ["Ally", "Bog"]);
});

test("Ball Lightning Breath: one roll; the primary at DC 24, the three nearest within 30 feet at DC 22, the same damage, recharge once", async () => {
    reset(); const count = posted.length;
    const near1 = token("N1", 200), near2 = token("N2", 300), near3 = token("N3", 400), farther = token("N4", 900), twin = token("T", 300);
    twin.y = 100;
    scene.tokens.push(near1, near2, near3, farther, twin);
    const original = globalThis.Roll;
    globalThis.Roll = class { constructor(f) { this.formula = f; } async evaluate() { this.total = 23; return this; } async toMessage(data) { posted.push({ roll: this.total, ...data }); return { id: "roll" }; } };
    try {
        await play(32, [ally]);
        const cards = posted.slice(count).filter((m) => m.flags?.[ID]?.card);
        assert.equal(posted.slice(count).filter((m) => m.roll).length, 1);
        const [primary, arcs] = cards.map((m) => m.flags[ID].card);
        assert.deepEqual([primary.targets.map((t) => t.name), primary.plan.resolution.check.against.value, primary.plan.resolution.sharedDamage.components[0].formula, Boolean(primary.plan.trigger.recharge)], [["Ally"], 24, "23[electricity]", true]);
        assert.deepEqual([arcs.targets.map((t) => t.name), arcs.plan.resolution.check.against.value, arcs.plan.resolution.sharedDamage.components[0].formula, Boolean(arcs.plan.trigger.recharge)], [["Bog", "N1", "N2"], 22, "23[electricity]", false]);
        const [primaryCard, arcCard] = posted.slice(count).filter((m) => m.flags?.[ID]?.card);
        await assert.rejects(live.asGM(primaryCard, "targets", null, { targetUuids: ["Token.Far"] }), /fixed/);
        await assert.rejects(live.asGM(arcCard, "targets", null, { targetUuids: ["Token.Far", "Token.N1", "Token.N2"] }), /closest/);
        await assert.rejects(live.asGM(arcCard, "targets", null, { targetUuids: ["Token.Bog", "Token.Gone", "Token.T"] }), /closest/, "a required creature gone: refused");
        await live.asGM(arcCard, "targets", null, { targetUuids: ["Token.Bog", "Token.N1", "Token.T"] });
        assert.deepEqual(arcCard.flags[ID].card.targets.map((t) => t.name), ["Bog", "N1", "T"], "a creature tied at the boundary swaps in");
        const before = posted.length;
        const distant = token("Distant", 2200);
        scene.tokens.push(distant);
        await play(32, [distant]);
        scene.tokens.pop();
        assert.equal(posted.length, before, "a primary past 100 feet: nothing rolled or posted");
    } finally { globalThis.Roll = original; scene.tokens.splice(scene.tokens.indexOf(near1), 5); }
});

test("Heat Beam in an encounter: DC 20, then 16, then 12 in the same round; a new round starts at 20 again", async () => {
    reset(); const count = posted.length;
    game.combat = { id: "c1", started: true, round: 1, turn: 0 };
    try {
        for (let i = 0; i < 4; i++) await play(11, [ally]);
        game.combat.round = 2;
        await play(11, [ally]);
        const dcs = posted.slice(count).filter((m) => m.flags?.[ID]?.card).map((m) => m.flags[ID].card.plan.resolution.check.against.value);
        assert.deepEqual(dcs, [20, 16, 12, 12, 20]);
    } finally { delete game.combat; }
});

test("Heat Beam: a dead creature or a hazard isn't counted; outside an encounter the picker checks first and again on choosing", async () => {
    reset(); const count = posted.length;
    const corpse = token("Corpse", 100); corpse.y = 100; corpse.actor.system.attributes.hp.value = 0; corpse.actor.isDead = true;
    const dying = token("Dying", 100); dying.y = 200; dying.actor.system.attributes.hp.value = 0; dying.actor.isDead = false;
    const trap = token("Trap", 100); trap.y = -100; trap.actor.isOfType = (type) => type !== "creature";
    scene.tokens.push(corpse, trap, dying);
    game.combat = { id: "c3", started: true, round: 1, turn: 0 };
    try {
        await play(11, [corpse]);
        await play(11, [trap]);
        await play(11, [dying]);
        await play(11, [ally, ally]);
        const cards = posted.slice(count).filter((m) => m.flags?.[ID]?.card);
        assert.deepEqual(cards.map((m) => m.flags[ID].card.plan.resolution.check.against.value), [20, 16], "a dying creature at 0 HP is alive; a repeated creature is one");
        assert.equal(cards[1].flags[ID].card.targets.length, 1);
        delete game.combat;
        const before = posted.length;
        await play(11, [ally, far]);
        assert.equal(posted.length, before, "the picker refuses two creatures");
        await play(11, [ally]);
        const picker = posted.at(-1);
        ally.x = 1000;
        await assert.rejects(live.asGM(picker, "mode", null, { mode: 0 }), /within 30 feet/);
        ally.x = 100;
        await live.asGM(picker, "mode", null, { mode: 0 });
        assert.equal(picker.flags[ID].card.check.dc ?? picker.flags[ID].card.plan.resolution.check.against.value, 20);
    } finally { delete game.combat; scene.tokens.splice(scene.tokens.indexOf(corpse), 3); }
});

test("Heat Beam: one living creature within 30 feet, checked before a use counts and on retarget; a card that didn't post isn't counted", async () => {
    reset(); const count = posted.length;
    game.combat = { id: "c2", started: true, round: 1, turn: 0 };
    const undead = token("Zombie", 100); undead.y = 100; undead.actor.system.traits = { value: ["undead"] };
    scene.tokens.push(undead);
    const create = ChatMessage.create;
    try {
        await play(11, [far]);
        await play(11, [ally, bog]);
        await play(11, [undead]);
        assert.equal(posted.length, count, "nothing posted or counted");
        ChatMessage.create = async () => null;
        await play(11, [ally]).catch(() => null);
        ChatMessage.create = create;
        await play(11, [ally]);
        const [card] = posted.slice(count).filter((m) => m.flags?.[ID]?.card);
        assert.equal(card.flags[ID].card.plan.resolution.check.against.value, 20, "the failed post wasn't a use");
        await assert.rejects(live.asGM(card, "targets", null, { targetUuids: ["Token.Ally", "Token.Bog"] }), /exactly one/);
        await assert.rejects(live.asGM(card, "targets", null, { targetUuids: ["Token.Far"] }), /within 30 feet/);
        await assert.rejects(live.asGM(card, "targets", null, { targetUuids: ["Token.Zombie"] }), /living/);
        await live.asGM(card, "targets", null, { targetUuids: ["Token.Ally", "Token.Ally"] });
        assert.equal(card.flags[ID].card.targets.length, 1, "a repeated creature is one row");
    } finally { ChatMessage.create = create; delete game.combat; scene.tokens.pop(); }
});
