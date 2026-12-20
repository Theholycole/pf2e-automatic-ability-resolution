// (Recheck 37) On the creature it holds: a known other holder refused, an unknown one the GM confirms, the card's creature fixed, the hold
// checked again at Apply; a move through creatures up to a size refuses a known bigger one.
import test from "node:test";
import assert from "node:assert/strict";

const ID = "pf2e-automatic-ability-resolution";
const posted = [];
const warns = [];
let answer = true;
const users = [{ id: "gm", isGM: true }];
const msgs = new Map();
Object.assign(globalThis, {
    Hooks: { on() {}, callAll() {} },
    ui: { notifications: { error() {}, warn: (m) => warns.push(m) } },
    game: { user: users[0], users: Object.assign(users, { activeGM: users[0] }), modules: { get: () => null }, messages: msgs, time: { worldTime: 0 }, combat: null },
    document: { getElementById: () => true, querySelectorAll: () => [] },
    foundry: { applications: { api: { DialogV2: { confirm: async () => answer } } }, utils: { deepClone: structuredClone } },
    ChatMessage: { getWhisperRecipients: () => [users[0]], getSpeaker: () => ({ alias: "Bergworm" }), create: async (data) => { const m = { id: `m${posted.length + 1}`, ...data, getFlag(id, k) { return this.flags?.[id]?.[k]; }, async update(changes) { for (const [key, value] of Object.entries(changes)) { if (!key.includes(".")) { this[key] = value; continue; } const path = key.split("."); const last = path.pop(); path.reduce((o, k) => (o[k] ??= {}), this)[last] = value; } return this; } }; posted.push(m); msgs.set(m.id, m); return m; } },
    fromUuidSync: () => null
});
users[0].isSelf = true;
const live = await import("../scripts/live.js");
const { compileAbility } = await import("../src/compiler/index.js");

const scene = { id: "s", grid: { size: 100, distance: 5 } };
const token = (name, { held = false, by = null, size = "med" } = {}) => {
    const actor = { uuid: `Actor.${name}`, name, type: "npc", system: { traits: { size: { value: size } }, attributes: { hp: { value: 50, max: 50 } } },
        itemTypes: { condition: held ? [{ slug: "grabbed", active: true }] : [], effect: by ? [{ flags: { [ID]: { timedCondition: { slug: "grabbed", sourceActorUuid: by } } } }] : [] } };
    return { id: name, uuid: `Token.${name}`, name, parent: scene, x: 0, y: 0, width: 1, height: 1, actor, document: null };
};
const worm = token("Bergworm");
const tokens = new Map();
globalThis.fromUuid = async (uuid) => tokens.get(uuid) ?? null;
tokens.set(worm.uuid, worm);
const gnaw = { type: "action", name: "Gnaw", uuid: null, actor: worm.actor, system: { slug: null, actionType: { value: "action" }, actions: { value: 1 }, traits: { value: [] }, rules: [], description: { value: "<p><strong>Requirements</strong> The bergworm has a creature Grabbed from its jaws Strike</p><hr /><p><strong>Effect</strong> The bergworm gnaws on the target creature. This deals @Damage[1d10[piercing],1d6[cold]]{1d10 piercing damage and 1d6 cold damage}.</p>" } } };
const plan = compileAbility(gnaw, { actor: worm.actor, pack: "pfs-season-3-bestiary" });

test("held: another known holder refused; unknown confirmed by the GM; the card's creature fixed; Apply refused once it's free", async () => {
    assert.equal(plan.lockTargets, true);
    const other = token("Other", { held: true, by: "Actor.Someone" });
    await live.playAbility(gnaw, plan, worm, [other]);
    assert.equal(posted.length, 0);
    assert.match(warns.at(-1), /held by another creature/);
    const free = token("Free");
    await live.playAbility(gnaw, plan, worm, [free]);
    assert.equal(posted.length, 0);
    const ally = token("Ally", { held: true });
    tokens.set(ally.uuid, ally);
    answer = false;
    await live.playAbility(gnaw, plan, worm, [ally]);
    assert.equal(posted.filter((m) => m.flags?.[ID]?.card).length, 0, "the GM said no");
    answer = true;
    await live.playAbility(gnaw, plan, worm, [ally]);
    const card = posted.find((m) => m.flags?.[ID]?.card);
    assert.ok(card);
    assert.doesNotMatch(card.content, /Use my targets/);
    await assert.rejects(live.asGM(card, "targets", null, { targetUuids: [free.uuid] }), /fixed/);
    ally.actor.itemTypes.condition.length = 0;
    await assert.rejects(live.asGM(card, "apply", null, {}), /isn't held by Bergworm as it was/);
});

// (Recheck 38) A known hold replaced — a new Grabbed, the grab Effect gone — isn't the hold it was posted on.
test("held: a replacement Grabbed is refused at Apply; the unchanged hold applies", async () => {
    posted.length = 0;
    const kept = token("Kept", { held: true, by: "Actor.Bergworm" });
    kept.actor.itemTypes.condition[0].id = "g1";
    kept.actor.itemTypes.effect[0].id = "e1";
    tokens.set(kept.uuid, kept);
    let applied = 0;
    kept.actor.applyDamage = async () => { applied++; };
    await live.playAbility(gnaw, plan, worm, [kept]);
    const card = posted.find((m) => m.flags?.[ID]?.card);
    kept.actor.itemTypes.condition[0] = { slug: "grabbed", active: true, id: "g2" };
    kept.actor.itemTypes.effect.length = 0;
    await assert.rejects(live.asGM(card, "apply", null, {}), /as it was/);
    assert.equal(applied, 0);
});

test("trample: a known Huge creature refused for a Small-or-smaller trample", async () => {
    posted.length = 0;
    const sunset = token("Sunset");
    sunset.actor.items = [{ type: "melee", name: "Headbutt", system: { damageRolls: { a: { damage: "1d8+2", damageType: "bludgeoning" } } } }];
    const trample = { type: "action", name: "Trample", uuid: null, actor: sunset.actor, system: { slug: null, actionType: { value: "action" }, actions: { value: 3 }, traits: { value: [] }, rules: [], description: { value: "<p>Princess Sunset Strides up to double its Speed and can move through the spaces of creatures of size Small or smaller, Trampling each creature whose space it enters. The monster deals the damage of the headbutt Strike, but trampled creatures can attempt a basic Reflex save at @Check[reflex|dc:14|basic]</p><p>@Localize[PF2E.NPC.Abilities.Glossary.Trample]</p>" } } };
    const tplan = compileAbility(trample, { actor: sunset.actor, pack: "one-shot-bestiary" });
    await live.playAbility(trample, tplan, sunset, [token("Giant", { size: "huge" })]);
    assert.equal(posted.length, 0);
    assert.match(warns.at(-1), /only small or smaller/);
    await live.playAbility(trample, tplan, sunset, [token("Kobold", { size: "sm" })]);
    const card = posted.find((m) => m.flags?.[ID]?.card);
    assert.match(card.content, /Only Small or smaller creatures, each once; it moves up to double its Speed/);
    // (Recheck 38: a retarget's list as resolved — the GM's own targets, no uuids sent — checked too.)
    users[0].targets = new Set([token("Giant2", { size: "huge" })]);
    await assert.rejects(live.asGM(card, "targets", null, {}), /only small or smaller/);
    users[0].targets = new Set();
});

// (Recheck 38) Gulping Charge: the creatures the GM confirmed it hit, fixed on the card; none targeted, nothing asked or posted.
test("Gulping Charge: confirmed creatures fixed; empty refused", async () => {
    posted.length = 0;
    const gw = token("Gluttonworm");
    gw.actor.items = [{ type: "melee", name: "Body", system: { damageRolls: { a: { damage: "4d8+18", damageType: "bludgeoning" } } } }];
    const gulp = { type: "action", name: "Gulping Charge", uuid: null, actor: gw.actor, system: { slug: null, actionType: { value: "action" }, actions: { value: 3 }, traits: { value: [] }, rules: [], description: { value: "<p>The gluttonworm Strides up to double its Speed and can move through the spaces of Large or smaller creatures, gulping each creature whose space the worm enters and attempting a body Strike against each of them.</p><p>The gluttonworm can use this Strike on each creature only once in a single use of Gulping Charge. Creatures can attempt a @Check[reflex|dc:41|basic] save against this damage.</p>" } } };
    const gplan = compileAbility(gulp, { actor: gw.actor, pack: "strength-of-thousands-bestiary" });
    await live.playAbility(gulp, gplan, gw, []);
    assert.equal(posted.length, 0);
    const small = token("Small", { size: "sm" });
    await live.playAbility(gulp, gplan, gw, [small]);
    const card = posted.find((m) => m.flags?.[ID]?.card);
    assert.doesNotMatch(card.content, /Use my targets/);
    await assert.rejects(live.asGM(card, "targets", null, { targetUuids: ["Token.Free"] }), /fixed/);
});

// (Recheck 39) A hold of unknown source replaced while the GM is asked: not posted. Another holder's surviving Effect isn't this hold.
test("held: replaced during the question refused; another holder's Effect doesn't keep an old card good", async () => {
    posted.length = 0;
    const u = token("Unknown", { held: true });
    u.actor.itemTypes.condition[0].id = "old";
    tokens.set(u.uuid, u);
    const confirm = foundry.applications.api.DialogV2.confirm;
    foundry.applications.api.DialogV2.confirm = async () => { u.actor.itemTypes.condition[0] = { slug: "grabbed", active: true, id: "new" }; return true; };
    try { await live.playAbility(gnaw, plan, worm, [u]); } finally { foundry.applications.api.DialogV2.confirm = confirm; }
    assert.equal(posted.filter((m) => m.flags?.[ID]?.card).length, 0);
    assert.match(warns.at(-1), /hold changed/);
    const both = token("Both", { held: true, by: "Actor.Bergworm" });
    both.actor.itemTypes.condition[0].id = "cA";
    both.actor.itemTypes.condition.push({ slug: "grabbed", active: true, id: "cB" });
    both.actor.itemTypes.effect[0].id = "eA";
    both.actor.itemTypes.effect.push({ id: "eB", flags: { [ID]: { timedCondition: { slug: "grabbed", sourceActorUuid: "Actor.Bergworm" } } } });
    tokens.set(both.uuid, both);
    await live.playAbility(gnaw, plan, worm, [both]);
    const card = posted.find((m) => m.flags?.[ID]?.card);
    assert.deepEqual(card.flags[ID].card.plan.heldBinding.effects, ["eA", "eB"]);
    // (Released and grabbed anew: new ids for this holder's Effect and condition; nothing of the posted hold left.)
    both.actor.itemTypes.condition.splice(0, 2, { slug: "grabbed", active: true, id: "cC" });
    both.actor.itemTypes.effect.splice(0, 2, { id: "eC", flags: { [ID]: { timedCondition: { slug: "grabbed", sourceActorUuid: "Actor.Bergworm" } } } });
    await assert.rejects(live.asGM(card, "apply", null, {}), /as it was/);
});

// (Recheck 40) Two holders, A (this one) and B: B stays while A is replaced → refused; B leaves with A unchanged (its suppressed Grabbed now
// shown) → applies.
test("held: two holders — B stays A replaced refused; B leaves A unchanged applies", async () => {
    const setup = (name) => {
        const t = token(name, { held: true, by: "Actor.Bergworm" });
        t.actor.itemTypes.condition.splice(0, 1, { slug: "grabbed", active: false, id: "cA", flags: { pf2e: { grantedBy: { id: "eA" } } } }, { slug: "grabbed", active: true, id: "cB", flags: { pf2e: { grantedBy: { id: "eB" } } } });
        t.actor.itemTypes.effect.splice(0, 1, { id: "eA", flags: { [ID]: { timedCondition: { slug: "grabbed", sourceActorUuid: "Actor.Bergworm" } } } }, { id: "eB", flags: { [ID]: { timedCondition: { slug: "grabbed", sourceActorUuid: "Actor.Other" } } } });
        let applied = 0;
        t.actor.applyDamage = async () => { applied++; };
        tokens.set(t.uuid, t);
        return { t, applied: () => applied };
    };
    posted.length = 0;
    const one = setup("Pair1");
    await live.playAbility(gnaw, plan, worm, [one.t]);
    const first = posted.find((m) => m.flags?.[ID]?.card);
    assert.deepEqual([first.flags[ID].card.plan.heldBinding.effects, first.flags[ID].card.plan.heldBinding.conditions], [["eA"], ["cA"]]);
    one.t.actor.itemTypes.condition.splice(0, 1, { slug: "grabbed", active: false, id: "cA2", flags: { pf2e: { grantedBy: { id: "eA2" } } } });
    one.t.actor.itemTypes.effect.splice(0, 1, { id: "eA2", flags: { [ID]: { timedCondition: { slug: "grabbed", sourceActorUuid: "Actor.Bergworm" } } } });
    await assert.rejects(live.asGM(first, "apply", null, {}), /as it was/);
    posted.length = 0;
    const two = setup("Pair2");
    await live.playAbility(gnaw, plan, worm, [two.t]);
    const second = posted.find((m) => m.flags?.[ID]?.card);
    two.t.actor.itemTypes.condition.splice(1, 1);
    two.t.actor.itemTypes.condition[0].active = true;
    two.t.actor.itemTypes.effect.splice(1, 1);
    // (Past the hold check: the next thing it needs, here a double without the core, is what stops it.)
    await assert.rejects(live.asGM(second, "apply", null, {}), /resolution core/);
});

// (Recheck 41) Unknown holder: the Grabbed shown (old) bound, not a suppressed duplicate (new); old removed and new shown, during the question or
// before Apply → refused; unchanged → applies.
test("held, unknown: a suppressed duplicate taking the shown one's place is refused, both timings", async () => {
    const make = (name) => {
        const t = token(name, { held: true });
        t.actor.itemTypes.condition.splice(0, 1, { slug: "grabbed", active: true, id: "old" }, { slug: "grabbed", active: false, id: "new" });
        let dealt = 0;
        t.actor.applyDamage = async () => { dealt++; };
        tokens.set(t.uuid, t);
        return { t, dealt: () => dealt };
    };
    const swap = (t) => { t.actor.itemTypes.condition.splice(0, 2, { slug: "grabbed", active: true, id: "new" }); };
    posted.length = 0;
    const during = make("SwapDuring");
    const confirm = foundry.applications.api.DialogV2.confirm;
    foundry.applications.api.DialogV2.confirm = async () => { swap(during.t); return true; };
    try { await live.playAbility(gnaw, plan, worm, [during.t]); } finally { foundry.applications.api.DialogV2.confirm = confirm; }
    assert.equal(posted.filter((m) => m.flags?.[ID]?.card).length, 0);
    const before = make("SwapBefore");
    await live.playAbility(gnaw, plan, worm, [before.t]);
    const card = posted.find((m) => m.flags?.[ID]?.card);
    assert.deepEqual(card.flags[ID].card.plan.heldBinding.conditions, ["old"]);
    swap(before.t);
    await assert.rejects(live.asGM(card, "apply", null, {}), /as it was/);
    assert.equal(before.dealt(), 0);
    posted.length = 0;
    const stable = make("Stable");
    await live.playAbility(gnaw, plan, worm, [stable.t]);
    await assert.rejects(live.asGM(posted.find((m) => m.flags?.[ID]?.card), "apply", null, {}), /resolution core/);
});

// (Position family part 2) Solidify Mist: one creature in its cloud, Medium or smaller — a Large one refused. Rollout Trample: "Wheels Up", the GM
// confirms on the printed words first.
test("Solidify Mist refuses a Large creature; Rollout Trample asks the GM about Wheels Up", async () => {
    const stalker = token("Stalker");
    stalker.actor.items = [{ name: "Mist Cloud", system: { rules: [{ key: "Aura", radius: 15 }] } }];
    tokens.set(stalker.uuid, stalker);
    const mist = { type: "action", name: "Solidify Mist", uuid: null, actor: stalker.actor, system: { slug: null, actionType: { value: "action" }, actions: { value: 1 }, traits: { value: [] }, rules: [], description: { value: "<p>The mist stalker makes its mist cloud congeal, causing the aura to be difficult terrain until the start of the mist stalker's next turn. In addition, the mist stalker can make the mist even thicker around a single Medium or smaller creature within the cloud. The creature must succeed at a @Check[reflex|dc:21] save or become @UUID[Compendium.pf2e.conditionitems.Item.eIcWbB5o3pP6OIMe]{Immobilized} until it Escapes or it is no longer in the mist cloud's emanation.</p>" } } };
    const mistPlan = compileAbility(mist, { actor: stalker.actor, pack: "pfs-season-2-bestiary" });
    assert.deepEqual(mistPlan.recipient, { count: 1, living: false, within: 15, maxSize: "medium" });
    posted.length = 0;
    await live.playAbility(mist, mistPlan, stalker, [token("Ogre", { size: "lg" })]);
    assert.equal(posted.length, 0);
    assert.match(warns.at(-1), /bigger than medium/);
    const hoop = token("Hooplamander");
    hoop.actor.items = [{ type: "melee", name: "Ridged Tail", system: { damageRolls: { a: { damage: "2d6+5", damageType: "bludgeoning" } } } }];
    tokens.set(hoop.uuid, hoop);
    const roll = { type: "action", name: "Rollout Trample", uuid: null, actor: hoop.actor, system: { slug: null, actionType: { value: "action" }, actions: { value: 3 }, traits: { value: [] }, rules: [], description: { value: "<p><strong>Requirements</strong> The hooplamander is Wheels Up</p>\n<hr />\n<p><strong>Effect</strong> As @UUID[Compendium.pf2e.bestiary-ability-glossary-srd.Item.UNah0bxXxkcZjxO3]{Trample} (Large or smaller, ridged tail, @Check[reflex|dc:22|basic]), except targets that critically fail their Reflex save are @UUID[Compendium.pf2e.conditionitems.Item.dfCMdR4wnpbYNTix]{Stunned 1}, and the hooplamander Unfurls at the end of its movement.</p>" } } };
    const rollPlan = compileAbility(roll, { actor: hoop.actor, pack: "howl-of-the-wild-bestiary" });
    assert.deepEqual([rollPlan.requires, rollPlan.confirmRequires, rollPlan.resolution.outcomes.criticalFailure.effects.map((e) => e.slug + e.value)], ["It is Wheels Up", true, ["stunned1"]]);
    const small = token("Kobold", { size: "sm" });
    tokens.set(small.uuid, small);
    answer = false;
    posted.length = 0;
    await live.playAbility(roll, rollPlan, hoop, [small]);
    assert.equal(posted.filter((m) => m.flags?.[ID]?.card).length, 0, "the GM said it isn't Wheels Up");
    answer = true;
    await live.playAbility(roll, rollPlan, hoop, [small]);
    assert.equal(posted.filter((m) => m.flags?.[ID]?.card).length, 1);
});

// (Recheck 43) Drill Deeper with no hand drill hit just before: refused, no card; Rollout Trample's question names Wheels Up.
test("Drill Deeper without its hit refused; Rollout Trample's dialog shows its requirement", async () => {
    const nils = token("Nils");
    tokens.set(nils.uuid, nils);
    const drill = { type: "action", name: "Drill Deeper", uuid: null, actor: nils.actor, system: { slug: null, actionType: { value: "action" }, actions: { value: 1 }, traits: { value: ["manipulate"] }, rules: [], description: { value: "<p><strong>Requirements</strong> Nils Kelveken hit a creature with a hand drill Strike with his previous action</p>\n<hr />\n<p><strong>Effect</strong> Nils grabs the drill and twists, drilling deeper into the victim. He automatically deals @Damage[1d8[piercing]] damage, and the creature being drilled into must succeed at a @Check[fortitude|dc:22] save to avoid taking an additional @Damage[1d6[bleed]] (@Damage[2d6[bleed]] on a critical failure).</p>" } } };
    const drillPlan = compileAbility(drill, { actor: nils.actor, pack: "malevolence-bestiary" });
    assert.deepEqual([drillPlan.trigger.followUp.strict, drillPlan.lockTargets], [true, true]);
    posted.length = 0;
    await live.playAbility(drill, drillPlan, nils, [token("Free"), token("Far")]);
    assert.equal(posted.filter((m) => m.flags?.[ID]?.card).length, 0);
    assert.match(warns.at(-1), /can't be used now/);
    const hoop = token("Hoop2");
    hoop.actor.items = [{ type: "melee", name: "Ridged Tail", system: { damageRolls: { a: { damage: "2d6+5", damageType: "bludgeoning" } } } }];
    const roll = { type: "action", name: "Rollout Trample", uuid: null, actor: hoop.actor, system: { slug: null, actionType: { value: "action" }, actions: { value: 3 }, traits: { value: [] }, rules: [], description: { value: "<p><strong>Requirements</strong> The hooplamander is Wheels Up</p>\n<hr />\n<p><strong>Effect</strong> As @UUID[Compendium.pf2e.bestiary-ability-glossary-srd.Item.UNah0bxXxkcZjxO3]{Trample} (Large or smaller, ridged tail, @Check[reflex|dc:22|basic]), except targets that critically fail their Reflex save are @UUID[Compendium.pf2e.conditionitems.Item.dfCMdR4wnpbYNTix]{Stunned 1}, and the hooplamander Unfurls at the end of its movement.</p>" } } };
    const rollPlan = compileAbility(roll, { actor: hoop.actor, pack: "howl-of-the-wild-bestiary" });
    const asked = [];
    const confirm = foundry.applications.api.DialogV2.confirm;
    foundry.applications.api.DialogV2.confirm = async (options) => { asked.push(options.content); return false; };
    try { await live.playAbility(roll, rollPlan, hoop, [token("Kob2", { size: "sm" })]); } finally { foundry.applications.api.DialogV2.confirm = confirm; }
    assert.match(asked[0], /^<p>Requirement: It is Wheels Up\.<\/p><p>Can it do this now\?<\/p>$/);
});

// (Recheck 44) Transpose: 1–2 within 50 feet, a pair the same size, itself only in a pair (dropped from the card); Ravenous Winds: the GM confirms the
// assignments; Ripping Grab: a creature it holds (or just hit), ripped free only on the GM's word.
test("Transpose limits, Winds confirmation, Ripping Grab's target and Pin", async () => {
    const { compileAbility: compile } = await import("../src/compiler/index.js");
    const amal = token("Amal");
    tokens.set(amal.uuid, amal);
    const tItem = { type: "action", name: "Transpose", uuid: null, actor: amal.actor, system: { slug: null, actionType: { value: "action" }, actions: { value: 1 }, traits: { value: [] }, rules: [], description: { value: "<p>The amalgamite chooses up to two destabilized creatures it can see within 50 feet and swaps their positions, or moves one such creature to an unoccupied space it can see within range. If the amalgamite chooses two creatures, it can choose itself as a target, but both targets must be the same size. An unwilling creature can attempt a @Check[will|dc:33] save. If either target succeeds at this saving throw, both are unaffected.</p>" } } };
    const tPlan = compile(tItem, { actor: amal.actor, pack: "hells-destiny-bestiary" });
    const cards = () => posted.filter((m) => m.flags?.[ID]?.card);
    posted.length = 0;
    answer = false;
    await live.playAbility(tItem, tPlan, amal, [token("A1"), token("A2"), token("A3")]);
    assert.match(warns.at(-1), /target 1–2 creatures/);
    const far = token("Far1");
    far.x = 1200;
    await live.playAbility(tItem, tPlan, amal, [far]);
    assert.match(warns.at(-1), /isn't within 50 feet/);
    await live.playAbility(tItem, tPlan, amal, [token("Big", { size: "lg" }), token("Small", { size: "sm" })]);
    assert.match(warns.at(-1), /same size/);
    await live.playAbility(tItem, tPlan, amal, [amal]);
    assert.match(warns.at(-1), /only as one of two/);
    assert.equal(cards().length, 0);
    await live.playAbility(tItem, tPlan, amal, [amal, token("Pal")]);
    const swap = cards()[0];
    assert.deepEqual([swap.flags[ID].card.targets.map((t) => t.name), swap.flags[ID].card.plan.lockTargets], [["Pal"], true]);
    // (Recheck 45: a willing target the GM names — off the card; both willing, no card, a note.)
    answer = true;
    posted.length = 0;
    await live.playAbility(tItem, tPlan, amal, [token("Will1"), token("Will2")]);
    assert.equal(cards().length, 0);
    assert.match(JSON.stringify(posted), /no save/);
    const frenzy = token("Frenzy");
    const wItem = { type: "action", name: "Ravenous Winds", uuid: null, actor: frenzy.actor, system: { slug: null, actionType: { value: "action" }, actions: { value: 2 }, traits: { value: [] }, rules: [], description: { value: "<p>The gale frenzy combines its powers over the wind to draw prey closer. Each segment of the troop selects a different target within 20 feet; a targeted creature must succeed at a @Check[fortitude|dc:28] save or be pulled adjacent to that segment of the troop. If a target was pulled off the ground and cannot fly, it then falls as normal.</p>" } } };
    const wPlan = compile(wItem, { actor: frenzy.actor, pack: "myth-speaker-bestiary" });
    posted.length = 0;
    answer = false;
    await live.playAbility(wItem, wPlan, frenzy, [token("W1"), token("W2")]);
    assert.equal(cards().length, 0);
    answer = true;
    await live.playAbility(wItem, wPlan, frenzy, [token("W1"), token("W2")]);
    assert.equal(cards()[0].flags[ID].card.plan.lockTargets, true);
    const wyvern = token("Wyvern");
    tokens.set(wyvern.uuid, wyvern);
    const rItem = { type: "action", name: "Ripping Grab", uuid: null, actor: wyvern.actor, system: { slug: null, actionType: { value: "action" }, actions: { value: 1 }, traits: { value: [] }, rules: [], description: { value: "<p><strong>Requirements</strong> The wyvern's last action was a success with a barbed tongue Strike, or it has a creature @UUID[Compendium.pf2e.conditionitems.Item.kWc1fhmv9LBiTuei]{Grabbed} using this action.</p>\n<hr />\n<p><strong>Effect</strong> If the target was @UUID[Compendium.pf2e.conditionitems.Item.eIcWbB5o3pP6OIMe]{Immobilized} by Pin to the Sky, the wyvern first painfully rips it free of the effect, dealing @Damage[4d12[piercing]] damage. Regardless of whether or not the target was previously immobilized, the wyvern Grabs the target until the end of the monster's next turn. The wyvern can't use its tongue to Strike creatures until the Grab ends. Using Ripping Grab extends the duration of the monster's Grab until the end of its next turn for all creatures grabbed by it. A grabbed creature can use the @UUID[Compendium.pf2e.actionspf2e.Item.SkZAQRkLLkmBQNB9]{Escape} action to get out of the grab, and the Grab ends for a grabbed creature if the barbtongued wyvern moves away from it.</p>" } } };
    const rPlan = compile(rItem, { actor: wyvern.actor, pack: "kingmaker-bestiary" });
    posted.length = 0;
    await live.playAbility(rItem, rPlan, wyvern, [token("Ally2"), token("Far2")]);
    await live.playAbility(rItem, rPlan, wyvern, [token("Loose")]);
    assert.equal(cards().length, 0);
    assert.match(warns.at(-1), /isn't Grabbed by its Ripping Grab/);
    // (Recheck 45: another grab of its own isn't this ability's.)
    const other = token("OtherGrab", { held: true, by: "Actor.Wyvern" });
    Object.assign(other.actor.itemTypes.effect[0], { id: "og1", name: "Grab: Grabbed" });
    await live.playAbility(rItem, rPlan, wyvern, [other]);
    assert.equal(cards().length, 0);
    const held = token("Held", { held: true, by: "Actor.Wyvern" });
    Object.assign(held.actor.itemTypes.effect[0], { id: "rg1", name: "Ripping Grab: Grabbed" });
    await live.playAbility(rItem, rPlan, wyvern, [held]);
    assert.equal(cards()[0].flags[ID].card.plan.resolution.outcomes.success.damage.mode, "none");
    const pinned = token("Pinned", { held: true, by: "Actor.Wyvern" });
    Object.assign(pinned.actor.itemTypes.effect[0], { id: "rg2", name: "Ripping Grab: Grabbed" });
    pinned.actor.itemTypes.condition.push({ slug: "immobilized", active: true });
    await live.playAbility(rItem, rPlan, wyvern, [pinned]);
    assert.deepEqual(cards()[1].flags[ID].card.plan.resolution.outcomes.success.damage.formulas, [{ formula: "4d12[piercing]" }]);
});
