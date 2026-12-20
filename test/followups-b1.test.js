// (Follow-up audit B1, 2026-12-20) Paired Strikes read from their pack text (test/fixtures/paired-strikes.json): Frozen and Stunning Flurry, Flurry of
// Blows, Hammer and Flail, Flooding Thrust and Dimensional Flurry — a save or rider per creature struck when the series is done.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const ID = "pf2e-automatic-ability-resolution";
const FIX = JSON.parse(fs.readFileSync(new URL("./fixtures/paired-strikes.json", import.meta.url)));
const posted = [];
const warns = [];
const users = [{ id: "gm", isGM: true }];
const scene = { uuid: "Scene.t", id: "t", grid: { size: 100, distance: 5 }, tokens: [] };
const tokenOf = (name, x = 100) => { const actor = { uuid: `Actor.${name}`, name, type: "npc", traits: new Set(), system: { attributes: { hp: { value: 30, max: 30 } } }, itemTypes: { action: [], condition: [], effect: [] }, conditions: { active: [] }, isOfType: (kind) => kind === "creature" }; return { id: name, uuid: `Token.${name}`, name, parent: scene, x, y: 0, width: 1, height: 1, elevation: 0, actor, object: null }; };
const items = new Map();
Object.assign(globalThis, {
    Hooks: { on() {}, callAll() {}, once() {} },
    ui: { notifications: { error() {}, warn: (text) => warns.push(text) } },
    game: { user: users[0], users: Object.assign(users, { activeGM: users[0] }), modules: { get: () => null }, messages: new Map(), time: { worldTime: 0 }, combat: null, combats: null },
    document: { getElementById: () => true, querySelectorAll: () => [] },
    canvas: { scene },
    ChatMessage: { getWhisperRecipients: () => users, getSpeaker: () => ({ alias: "GM" }), create: async (data) => { posted.push(data); return { id: `m${posted.length}`, ...data }; } },
    fromUuidSync: () => null,
    fromUuid: async (uuid) => items.get(uuid) ?? [...scene.tokens, ...scene.tokens.map((token) => token.actor)].find((each) => each.uuid === uuid) ?? null
});
const live = await import("../scripts/live.js");
const { compileAbility } = await import("../src/compiler/index.js");
const cards = () => posted.filter((data) => data.flags?.[ID]?.card).map((data) => data.flags[ID].card);
const asked = [];
globalThis.foundry = { applications: { api: { DialogV2: { confirm: async ({ content }) => { asked.push(content); return asked.answer ?? false; } } } } };

function creature(name) {
    const fix = FIX[name];
    const t = tokenOf(fix.creature.replace(/\W+/g, ""), 0);
    t.actor.rollOptions = { all: {}, damage: {} };
    t.actor.toggles = [];
    t.actor.toggleRollOption = async () => {};
    t.actor.items = [...fix.strikes.map((strike) => ({ type: "melee", name: strike.name, system: { traits: { value: strike.traits }, damageRolls: { a: strike.damage } } })), ...(fix.otherActions ?? []).map((action) => ({ type: "action", name: action.name, system: { description: { value: action.description } } }))];
    const item = { type: "action", id: name.replace(/\W+/g, ""), name, uuid: null, actor: t.actor, flags: {}, async setFlag(scope, key, value) { (this.flags[scope] ??= {})[key] = value; }, async unsetFlag(scope, key) { delete this.flags[scope]?.[key]; }, system: { slug: null, actionType: { value: "action" }, actions: { value: fix.actions }, traits: { value: [] }, rules: fix.rules, description: { value: fix.description } } };
    const plan = compileAbility(item, { actor: t.actor, pack: fix.pack });
    scene.tokens = [t];
    const weapon = (strikeName, ranged = false) => {
        const own = fix.strikes.find((strike) => strike.name === strikeName);
        const w = { name: strikeName, type: "melee", uuid: `Item.${t.id}-${strikeName.replace(/\W+/g, "")}`, actor: t.actor, isRanged: ranged, system: { traits: { value: own?.traits ?? [] } } };
        items.set(w.uuid, w);
        return w;
    };
    return { t, item, plan, weapon };
}
const foes = (...names) => { const list = names.map((name, index) => tokenOf(name, 100 * (index + 1))); scene.tokens.push(...list); return list; };
const attack = (src, target, weapon, outcome) => live.cardsForRiders({ token: src, actor: src.actor, flags: { pf2e: { origin: { uuid: weapon.uuid }, context: { type: "attack-roll", target: { token: target?.uuid ?? null }, outcome, options: [] } } } });
const taken = (victim, weapon, lost = 5) => live.seriesAfterDamage({ token: victim, flags: { pf2e: { context: { type: "damage-taken" }, origin: { uuid: weapon.uuid }, appliedDamage: { uuid: victim.actor.uuid, isHealing: false, updates: lost ? [{ path: "system.attributes.hp.value", value: lost }] : [] } } } });
const fresh = () => { posted.length = 0; warns.length = 0; asked.length = 0; asked.answer = false; };
const summary = () => cards().map((card) => [card.targets.map((t) => t.name).join("+"), card.plan.resolution.check.against?.value ?? card.plan.resolution.check.roll]);

test("Frozen and Stunning Flurry: a save for each creature a Strike hit and damaged — once, even hit twice; a miss or no damage, none; other Strikes not counted", async () => {
    fresh();
    let c = creature("Frozen Flurry");
    const [a, b] = foes("FA", "FB");
    const claw = c.weapon("Claw"), icicle = c.weapon("Icicle", true);
    await live.playAbility(c.item, c.plan, c.t, []);
    await attack(c.t, a, claw, "success");
    await taken(a, claw);
    await attack(c.t, a, icicle, "criticalSuccess");
    await taken(a, icicle);
    assert.deepEqual(summary(), [["FA", 37]]);
    assert.deepEqual(cards()[0].plan.resolution.check.traits, ["incapacitation"]);
    // (Different creatures: one damaged, one resisted.)
    fresh();
    c = creature("Frozen Flurry");
    const [d, e] = foes("FD", "FE");
    await live.playAbility(c.item, c.plan, c.t, []);
    await attack(c.t, d, c.weapon("Claw"), "success");
    await taken(d, c.weapon("Claw"));
    await attack(c.t, e, c.weapon("Claw"), "success");
    await taken(e, c.weapon("Claw"), 0);
    assert.deepEqual(summary(), [["FD", 37]]);
    // (Damage never shown for one: the GM asked about it, once — No, nothing.)
    fresh();
    c = creature("Frozen Flurry");
    const [g] = foes("FG");
    await live.playAbility(c.item, c.plan, c.t, []);
    await attack(c.t, g, c.weapon("Claw"), "success");
    await attack(c.t, g, c.weapon("Claw"), "failure");
    await live.endSeries(c.t.actor.uuid);
    assert.equal(asked.length, 1);
    assert.deepEqual(summary(), []);
    // (Stunning Flurry: an unarmed Strike counts, its staff doesn't.)
    fresh();
    c = creature("Stunning Flurry");
    const [h] = foes("SH");
    await live.playAbility(c.item, c.plan, c.t, []);
    await attack(c.t, h, c.weapon("Khakkhara"), "success");
    assert.deepEqual(summary(), []);
    fresh();
    c = creature("Stunning Flurry");
    const [k] = foes("SK");
    await live.playAbility(c.item, c.plan, c.t, []);
    await attack(c.t, k, c.weapon("Fist"), "success");
    await taken(k, c.weapon("Fist"));
    await attack(c.t, k, c.weapon("Temple Bell"), "failure");
    assert.deepEqual(summary(), [["SK", 39]]);
});

test("Flurry of Blows: both Strikes at one creature and either hit — the save; Strikes at two creatures, none", async () => {
    fresh();
    let c = creature("Flurry of Blows");
    const [a, b] = foes("VA", "VB");
    const fist = c.weapon("Fist");
    await live.playAbility(c.item, c.plan, c.t, []);
    await attack(c.t, a, fist, "failure");
    await attack(c.t, a, fist, "success");
    assert.deepEqual(summary(), [["VA", 24]]);
    fresh();
    c = creature("Flurry of Blows");
    await live.playAbility(c.item, c.plan, c.t, []);
    await attack(c.t, a, c.weapon("Fist"), "success");
    await attack(c.t, b, c.weapon("Fist"), "success");
    assert.deepEqual(summary(), []);
    // (One Strike, then a maneuver: End — not both Strikes, no save.)
    fresh();
    c = creature("Flurry of Blows");
    await live.playAbility(c.item, c.plan, c.t, []);
    assert.ok(posted.some((data) => data.flags?.[ID]?.seriesEnd), "its End button");
    await attack(c.t, a, c.weapon("Fist"), "success");
    await live.endSeries(c.t.actor.uuid);
    assert.deepEqual(summary(), []);
});

test("Hammer and Flail: one Strike with each weapon at the one creature, both hit — the void damage card; a second flail Strike not counted", async () => {
    fresh();
    const c = creature("Hammer and Flail");
    const [a] = foes("HA");
    await live.playAbility(c.item, c.plan, c.t, []);
    await attack(c.t, a, c.weapon("War Flail"), "success");
    await attack(c.t, a, c.weapon("War Flail"), "success");
    assert.match(warns.at(-1), /one Strike with each of its war flail and warhammer/);
    await attack(c.t, a, c.weapon("Warhammer"), "criticalSuccess");
    const card = cards()[0];
    assert.deepEqual([card.targets.map((t) => t.name), card.plan.resolution.outcomes.success.damage.formulas[0].formula, card.plan.resolution.outcomes.success.effects[0]], [["HA"], "2d6[void]", { kind: "temp-hp", fromDamage: true, recipient: "self", duration: { mode: "fixed", value: 1, unit: "hours", expiry: null, anchor: "effect-start" } }]);
});

test("Flooding Thrust: its two tentacle Strikes at the one creature, either hit — one Reflex card (double damage, sickened 2 on a critical failure)", async () => {
    fresh();
    const c = creature("Flooding Thrust");
    const [a] = foes("QA");
    await live.playAbility(c.item, c.plan, c.t, []);
    await attack(c.t, a, c.weapon("Tentacle"), "success");
    await attack(c.t, a, c.weapon("Tentacle"), "success");
    const card = cards()[0];
    assert.deepEqual(summary(), [["QA", 30]]);
    assert.deepEqual(card.plan.resolution.outcomes.criticalFailure.damage.formulas, [{ formula: "2*(2d6+5)[bludgeoning]" }]);
    assert.match(c.plan.notes.join(" "), /ventral tube is in water.*two tentacle Strikes at the one creature, dealing piercing damage instead of bludgeoning/);
});

test("Dimensional Flurry: a Will save for each creature struck, when the flurry is done — its last Strike or End", async () => {
    fresh();
    const c = creature("Dimensional Flurry");
    const [a, b, d] = foes("DA", "DB", "DD");
    await live.playAbility(c.item, c.plan, c.t, []);
    await attack(c.t, a, c.weapon("Tentacle"), "success");
    await attack(c.t, a, c.weapon("Spatial Pincers"), "success");
    await attack(c.t, b, c.weapon("Warpspines", true), "criticalSuccess");
    await attack(c.t, d, c.weapon("Tentacle"), "failure");
    assert.deepEqual(summary(), [], "not before the flurry's done");
    await live.endSeries(c.t.actor.uuid);
    assert.deepEqual(summary(), [["DA", 46], ["DB", 46]]);
    assert.deepEqual(cards()[0].plan.resolution.outcomes.failure.manualInstructions, ["{target} is teleported to a location of {source}'s choice within 60 feet of it."]);
});

// (Recheck 117) Each creature's own question and evidence: B's damage while A's question is open keeps both; the use's time checked after a
// lookup and at End; a card that can't be made doesn't stop the others and is told to the GM; whole weapon names; an earlier use's question
// asked at a new series' first attack; Tentacle Stab's limits in Flooding Thrust's note.
const tick = () => new Promise((resolve) => setImmediate(resolve));
const askLater = () => { let answer; globalThis.foundry.applications.api.DialogV2.confirm = async ({ content }) => { asked.push(content); return new Promise((resolve) => (answer = resolve)); }; return (value) => answer(value); };
const askAuto = () => { globalThis.foundry.applications.api.DialogV2.confirm = async ({ content }) => { asked.push(content); return asked.answer ?? false; }; };
let round = 0;
const flurry = (name) => { const c = creature(name); round++; c.t.actor.uuid = `Actor.${name.replace(/\W+/g, "")}-${round}`; return c; };

test("Frozen Flurry: B's damage (or its resistance) while A's question is open — Yes still gives A its save", async () => {
    for (const [mode, expected] of [["damaged", ["B", "A"]], ["resisted", ["A"]]]) {
        fresh();
        const answer = askLater();
        const c = flurry("Frozen Flurry");
        const [a, b] = foes(`A-${mode}`, `B-${mode}`);
        const claw = c.weapon("Claw");
        await live.playAbility(c.item, c.plan, c.t, []);
        await attack(c.t, a, claw, "success");
        const second = attack(c.t, b, claw, "success");
        await tick();
        await taken(b, claw, mode === "resisted" ? 0 : 4);
        answer(true);
        await second;
        assert.deepEqual(cards().map((card) => card.targets[0].name), expected.map((name) => `${name}-${mode}`), mode);
    }
    askAuto();
});

test("past its time: no save after a lookup that outlasts it, none at a late End — the GM told", async () => {
    fresh();
    const now = Date.now;
    const c = flurry("Dimensional Flurry");
    const [a] = foes("Late");
    await live.playAbility(c.item, c.plan, c.t, []);
    await attack(c.t, a, c.weapon("Tentacle"), "success");
    Date.now = () => now() + 601000;
    try { await live.endSeries(c.t.actor.uuid); } finally { Date.now = now; }
    assert.deepEqual(cards(), []);
    assert.ok(posted.some((data) => /its turn or its time had passed/.test(data.content ?? "")));
});

test("Dimensional Flurry: one card that can't be made — the next still posts, the GM told which save to roll", async () => {
    fresh();
    const c = flurry("Dimensional Flurry");
    const [a, b] = foes("NullA", "OkB");
    await live.playAbility(c.item, c.plan, c.t, []);
    await attack(c.t, a, c.weapon("Tentacle"), "success");
    await attack(c.t, b, c.weapon("Tentacle"), "success");
    const create = ChatMessage.create;
    let first = true;
    ChatMessage.create = async (data) => { if (data.flags?.[ID]?.card && first) { first = false; throw new Error("veto"); } return create(data); };
    try { await live.endSeries(c.t.actor.uuid); } finally { ChatMessage.create = create; }
    assert.deepEqual(cards().map((card) => card.targets[0].name), ["OkB"]);
    assert.ok(posted.some((data) => /its card for NullA couldn't be posted — roll a DC 46 Will save by hand/.test(data.content ?? "")));
});

test("Frozen Flurry: only its claw and icicle by name — Claw Hammer, Bear Claw or C aren't them", async () => {
    for (const name of ["Claw Hammer", "Bear Claw", "C"]) {
        fresh();
        const c = flurry("Frozen Flurry");
        const [a] = foes(`N-${name}`);
        await live.playAbility(c.item, c.plan, c.t, []);
        const w = c.weapon(name);
        await attack(c.t, a, w, "success");
        await taken(a, w);
        await attack(c.t, a, c.weapon("Claw"), "failure");
        assert.deepEqual(cards(), [], name);
    }
});

test("an earlier flurry's open question asked at a new flurry's first Strike, as at any other attack", async () => {
    fresh();
    asked.answer = true;
    const c = flurry("Frozen Flurry");
    const [a, b] = foes("PrevA", "PrevB");
    const claw = c.weapon("Claw");
    await live.playAbility(c.item, c.plan, c.t, []);
    await attack(c.t, a, claw, "failure");
    await attack(c.t, b, claw, "success");
    await live.playAbility(c.item, c.plan, c.t, []);
    await attack(c.t, a, claw, "failure");
    // (Recheck 118: that earlier question runs alongside, not before, the new Strike.)
    for (let i = 0; i < 5; i++) await tick();
    assert.equal(asked.length, 1);
    assert.deepEqual(cards().map((card) => card.targets[0].name), ["PrevB"]);
});

test("Flooding Thrust's note: Tentacle Stab once per round, no Grab", () => {
    assert.match(creature("Flooding Thrust").plan.notes[1], /^Its Tentacle Stab \(once per round\): two tentacle Strikes at the one creature, dealing piercing damage instead of bludgeoning, and it can't Grab with them;/);
});

// (Recheck 118) A new flurry's Strike recorded without waiting on the GM's answer about an earlier one: C's damage (or resistance) arriving
// while B's question is open decides C by itself — no question about C.
test("a new flurry's hit isn't held up by the earlier flurry's open question", async () => {
    for (const [mode, expected] of [["damaged", ["C-damaged"]], ["resisted", []]]) {
        fresh();
        const answer = askLater();
        const c = flurry("Frozen Flurry");
        const [a, b, d] = foes(`A-${mode}`, `B-${mode}`, `C-${mode}`);
        const claw = c.weapon("Claw");
        await live.playAbility(c.item, c.plan, c.t, []);
        await attack(c.t, a, claw, "failure");
        await attack(c.t, b, claw, "success");
        await live.playAbility(c.item, c.plan, c.t, []);
        const first = attack(c.t, d, claw, "success");
        await tick();
        await taken(d, claw, mode === "resisted" ? 0 : 5);
        answer(false);
        await first;
        await attack(c.t, a, claw, "failure");
        assert.equal(asked.length, 1, `${mode}: only B asked`);
        assert.deepEqual(cards().map((card) => card.targets[0].name), expected, mode);
    }
    askAuto();
});
