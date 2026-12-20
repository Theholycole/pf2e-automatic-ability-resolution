// (Follow-up audit A4, 2026-12-20) Check assists read from their pack text (test/fixtures/check-assists.json): Call to Halt's one Intimidation
// check against each chosen creature's Will DC, its immunity whatever the result; Distracting Drone's Performance against an observer's Will DC
// (its typed @Check read as the plain one), its requirement a note; Snuff's flat DC 10 for each creature taking persistent fire, ending that and
// no other persistent damage.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const FIX = JSON.parse(fs.readFileSync(new URL("./fixtures/check-assists.json", import.meta.url)));
const users = [{ id: "gm", isGM: true, isSelf: true }];
const items = new Map();
Object.assign(globalThis, {
    Hooks: { on() {}, callAll() {}, once() {} },
    ui: { notifications: { error() {}, warn() {}, info() {} } },
    game: { user: users[0], users: Object.assign(users, { activeGM: users[0] }), modules: { get: () => null }, messages: new Map(), time: { worldTime: 0 }, combat: null, combats: null },
    document: { getElementById: () => true, querySelectorAll: () => [] },
    canvas: { scene: { tokens: [] } },
    ChatMessage: { getWhisperRecipients: () => users, getSpeaker: () => ({ alias: "GM" }), create: async (data) => ({ id: "m", ...data }) },
    fromUuidSync: () => null,
    fromUuid: async (uuid) => items.get(uuid) ?? null
});
const live = await import("../scripts/live.js");
const { compileAbility } = await import("../src/compiler/index.js");
const { cardCheck, recordRoll, degreeFrom } = await import("../src/live/card.js");

const plan = (name) => {
    const fix = FIX[name];
    const actor = { name: fix.creature, type: "npc", items: [], system: { skills: {} } };
    return compileAbility({ type: "action", name, uuid: null, actor, system: { slug: null, actionType: { value: "action" }, actions: { value: fix.actions }, traits: { value: fix.traits }, rules: [], description: { value: fix.description } } }, { actor, pack: fix.pack });
};

test("the three compile from their pack text", () => {
    const halt = plan("Call to Halt");
    assert.deepEqual([halt.resolution.check, halt.targeting.range, halt.trigger.immunity.degrees, halt.trigger.immunity.duration], [{ roll: "skill", statistic: "intimidation", against: { dc: "target", statistic: "will" }, once: true }, "30 feet", ["criticalSuccess", "success", "failure", "criticalFailure"], { value: 10, unit: "minutes" }]);
    assert.deepEqual(halt.resolution.outcomes.criticalSuccess.effects.map((e) => [e.slug, e.value]), [["paralyzed", null], ["frightened", 2]]);
    assert.deepEqual([halt.resolution.outcomes.success.effects.map((e) => [e.slug, e.value]), halt.resolution.outcomes.success.modifiers.map((m) => [m.selector, m.value])], [[["frightened", 1]], [["all-speeds", -10]]]);
    assert.match(halt.notes.at(-1), /^One check, compared with each target's Will DC\.$/);
    const drone = plan("Distracting Drone");
    assert.deepEqual([drone.resolution.check, drone.targeting.range, drone.targeting.target], [{ roll: "skill", statistic: "performance", against: { dc: "target", statistic: "will" } }, "30 feet", "1 creature"]);
    for (const degree of ["criticalSuccess", "success"]) assert.deepEqual(drone.resolution.outcomes[degree].effects.map((e) => [e.slug, e.duration.value, e.duration.unit]), [["fascinated", 1, "rounds"], ["off-guard", 1, "rounds"]], degree);
    assert.deepEqual(drone.resolution.outcomes.failure.effects, []);
    assert.deepEqual(drone.notes, ["Only if the street musician is playing their instrument."]);
    const snuff = plan("Snuff");
    assert.deepEqual([snuff.resolution.check, snuff.targeting], [{ roll: "flat", statistic: "flat", against: { dc: "fixed", value: 10 } }, { target: null, range: null, area: { type: "emanation", value: 30 }, around: true, taking: "fire" }]);
    for (const degree of ["criticalSuccess", "success"]) assert.deepEqual(snuff.resolution.outcomes[degree].effects, [{ kind: "end-condition", slugs: ["persistent-damage-fire"] }]);
    assert.deepEqual(snuff.resolution.outcomes.failure.effects, []);
    assert.deepEqual(snuff.notes, ["All non-magical fire is automatically extinguished.", "If Snuff overlaps with an ongoing fire effect, Snuff attempts to counteract the fire effect."]);
});

test("cards: Snuff a flat check each target rolls; Call to Halt one roll for every target, its degree by each DC", () => {
    assert.deepEqual(cardCheck(plan("Snuff")), { kind: "save", statistic: "flat", dc: 10, basic: false });
    const check = cardCheck(plan("Call to Halt"));
    assert.deepEqual([check.kind, check.statistic, check.against, check.once], ["check", "intimidation", "will", true]);
    const state = { check, targets: [{ id: "a", dc: 20 }, { id: "b", dc: 25 }, { id: "c", dc: 31 }, { id: "d", dc: 41 }] };
    const after = recordRoll(state, "a", { total: 30, natural: 14, degree: "criticalSuccess" });
    assert.deepEqual(after.targets.map((t) => [t.id, t.total, t.degree]), [["a", 30, "criticalSuccess"], ["b", 30, "success"], ["c", 30, "failure"], ["d", 30, "criticalFailure"]]);
    // (PF2e's reroll of the one check, a Hero Point: every row again.)
    const reroll = recordRoll(after, "a", { total: 21, natural: 20, degree: "success" });
    assert.deepEqual(reroll.targets.map((t) => t.degree), ["success", "success", "failure", "failure"]);
    assert.deepEqual([degreeFrom(15, 20, 25), degreeFrom(26, 1, 25), degreeFrom(35, 1, 25)], ["failure", "failure", "success"]);
    // (An ordinary check: its own row only.)
    const each = recordRoll({ ...state, check: { ...check, once: false } }, "a", { total: 30, natural: 14, degree: "criticalSuccess" });
    assert.deepEqual(each.targets.map((t) => t.degree ?? null), ["criticalSuccess", null, null, null]);
});

test("Snuff's success ends persistent fire only — persistent bleed stays", async () => {
    const deleted = [];
    const condition = (id, slug, damageType) => ({ id, slug, system: damageType ? { persistent: { damageType } } : {} });
    const actor = { uuid: "Actor.burning", name: "Burning", itemTypes: { condition: [condition("f", "persistent-damage", "fire"), condition("b", "persistent-damage", "bleed"), condition("o", "off-guard")] }, deleteEmbeddedDocuments: async (type, ids) => { deleted.push(...ids); actor.itemTypes.condition = actor.itemTypes.condition.filter((c) => !ids.includes(c.id)); } };
    items.set(actor.uuid, actor);
    const line = await live.applyChange({ op: "end", target: "t", what: { conditions: ["persistent-damage-fire"] } }, { source: { name: "Venexus" }, targets: [{ id: "t", actorUuid: actor.uuid, name: "Burning" }] });
    assert.deepEqual(deleted, ["f"]);
    assert.equal(line, "Burning is no longer taking persistent fire damage");
});

test("Distracting Drone: the musician's Performance while playing an instrument (+11, not +8) — the +3 on the check", () => {
    const fix = FIX["Distracting Drone"];
    const actor = { name: fix.creature, type: "npc", items: [], system: { skills: { performance: { base: 8, special: [{ base: 11, label: "when playing an instrument" }] } } } };
    const drone = compileAbility({ type: "action", name: "Distracting Drone", uuid: null, actor, system: { slug: null, actionType: { value: "action" }, actions: { value: 1 }, traits: { value: [] }, rules: [], description: { value: fix.description } } }, { actor, pack: fix.pack });
    assert.deepEqual(drone.resolution.check.bonus, { value: 3, type: "untyped" });
    assert.deepEqual(cardCheck(drone).bonus, { value: 3, type: "untyped" });
});

// (Found live) A token on the canvas, not only its document: the creatures around it from its scene.
test("tokensAround takes a placed token as well as its document", () => {
    const scene = { grid: { size: 100, distance: 5 }, tokens: [] };
    const mk = (id, x, extra = {}) => ({ id, x, y: 0, width: 1, height: 1, parent: scene, hidden: false, disposition: 1, actor: { isOfType: () => true, isDead: false, itemTypes: { condition: [] } }, ...extra });
    const source = mk("s", 0), near = mk("n", 100), far = mk("f", 1000);
    scene.tokens.push(source, near, far);
    const placed = { document: source, parent: { children: [] } };
    assert.deepEqual(live.tokensAround(placed, 30).map((t) => t.id), live.tokensAround(source, 30).map((t) => t.id));
    assert.deepEqual(live.tokensAround(placed, 30).map((t) => t.id), ["n"]);
});
