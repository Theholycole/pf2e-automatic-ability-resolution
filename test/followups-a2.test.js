// (Follow-up audit A2, 2026-12-20) Overhand Smash: one greataxe Strike with its sheet's own +8 toggle on, put back after the damage or a miss,
// never the module's +8 as well; Fortitude 17 against Prone only on a hit. Blood Draw: only straight after a proboscis hit, on that creature,
// 1d6 bleed for an animal, else 1d4.
import test from "node:test";
import assert from "node:assert/strict";

const ID = "pf2e-automatic-ability-resolution";
const posted = [];
const warns = [];
const users = [{ id: "gm", isGM: true }];
const scene = { uuid: "Scene.t", grid: { size: 100, distance: 5 }, tokens: [] };
const tokenOf = (name, x, traits = []) => { const actor = { uuid: `Actor.${name}`, name, type: "npc", traits: new Set(traits), system: { attributes: { hp: { value: 30, max: 30 } }, traits: { value: traits } }, itemTypes: { action: [], condition: [], effect: [] }, conditions: { active: [] }, isOfType: (kind) => kind === "creature" }; return { id: name, uuid: `Token.${name}`, name, parent: scene, x, y: 0, width: 1, height: 1, elevation: 0, actor, object: null }; };
const items = new Map();
Object.assign(globalThis, {
    Hooks: { on() {}, callAll() {} },
    ui: { notifications: { error() {}, warn: (text) => warns.push(text) } },
    game: { user: users[0], users: Object.assign(users, { activeGM: users[0] }), modules: { get: () => null }, messages: new Map(), time: { worldTime: 0 } },
    document: { getElementById: () => true, querySelectorAll: () => [] },
    canvas: { scene },
    ChatMessage: { getWhisperRecipients: () => users, getSpeaker: () => ({ alias: "GM" }), create: async (data) => { posted.push(data); return { id: `m${posted.length}`, ...data }; } },
    fromUuidSync: () => null,
    fromUuid: async (uuid) => items.get(uuid) ?? [...scene.tokens, ...scene.tokens.map((token) => token.actor)].find((each) => each.uuid === uuid) ?? null
});
users[0].isSelf = true;
const live = await import("../scripts/live.js");
const { compileAbility } = await import("../src/compiler/index.js");
// (An encounter with these tokens in it, viewed.)
const setCombat = (tokens, id = "c") => { const combat = { id, started: true, round: 1, turn: 0, combatants: tokens.map((t) => ({ tokenId: t.id })) }; game.combat = combat; game.combats = [combat]; return combat; };
const cards = () => posted.filter((data) => data.flags?.[ID]?.card);
const attack = (src, target, item, outcome) => { items.set(item.uuid, item); return live.cardsForRiders({ token: src, actor: src.actor, flags: { pf2e: { origin: { uuid: item.uuid }, context: { type: "attack-roll", target: { token: target.uuid }, outcome, options: [] } } } }); };

const SMASH = '<p><strong>Requirements</strong> Volodmyra is wielding her greataxe and is adjacent to an enemy</p>\n<p><strong>Effect</strong> Volodmyra raises her greataxe above her head and puts all of her might into a single attack. If the attack hits, Volodmyra deals an additional 8 points of damage and the opponent must succeed at a @Check[fortitude|dc:17|options:inflicts:prone] save to avoid being knocked @UUID[Compendium.pf2e.conditionitems.Item.j91X7x0XSomq8d60]{Prone}.</p>';
const SMASH_RULES = [{ key: "Note", predicate: ["overhand-smash"], selector: ["greataxe-damage"], text: "x", title: "{item|name}", visibility: "owner" }, { domain: "damage", key: "RollOption", option: "overhand-smash", toggleable: true }, { key: "FlatModifier", predicate: ["overhand-smash"], selector: "greataxe-damage", value: 8 }];
const DRAW = "<p>If the fly's last action was a successful proboscis Strike, it sucks its target's blood. The target takes @Damage[1d4[bleed]] (or @Damage[1d6[bleed]] if the target is an animal).</p>";

function volodmyra() {
    const t = tokenOf("Volodmyra", 0);
    const toggles = [];
    t.actor.rollOptions = { damage: {} };
    t.actor.toggleRollOption = async (domain, option, itemId, value) => { toggles.push([domain, option, itemId, value]); t.actor.rollOptions[domain][option] = value; };
    t.actor.items = [{ type: "melee", name: "Greataxe", system: { damageRolls: { a: { damage: "1d12+4", damageType: "slashing" } }, traits: { value: ["magical", "sweep"] } } }];
    return { t, toggles };
}
// (Its flags as Foundry keeps them: set and unset read back.)
const smashItem = (actor, rules = SMASH_RULES) => ({ type: "action", id: "smash", name: "Overhand Smash", uuid: null, actor, flags: {}, async setFlag(scope, key, value) { (this.flags[scope] ??= {})[key] = value; }, async unsetFlag(scope, key) { delete this.flags[scope]?.[key]; }, system: { slug: null, actionType: { value: "action" }, actions: { value: 2 }, traits: { value: [] }, rules, description: { value: SMASH } } });

test("Overhand Smash compiles to one greataxe Strike: its sheet's toggle, no module +8; Fortitude 17 vs Prone on a failure", () => {
    const { t } = volodmyra();
    const plan = compileAbility(smashItem(t.actor), { actor: t.actor });
    assert.deepEqual([plan.builtin, plan.strike, plan.onHit.damage, plan.nativeToggle], ["strike-activity", "greataxe", [], { domain: "damage", option: "overhand-smash" }]);
    const save = plan.onHit.save.resolution;
    assert.deepEqual([save.check.statistic, save.check.against.value, save.outcomes.success.effects, save.outcomes.failure.effects.map((e) => e.slug)], ["fortitude", 17, [], ["prone"]]);
    // Without the sheet's rules: the module adds the 8 itself.
    assert.deepEqual(compileAbility(smashItem(t.actor, []), { actor: t.actor }).onHit.damage, ["8[strike]"]);
});

test("Overhand Smash live: toggle on for the Strike; a hit's save card, the toggle off after its damage; a miss puts it back at once; a toggle already on left alone", async () => {
    const { t, toggles } = volodmyra();
    const foe = tokenOf("Foe", 100);
    scene.tokens.push(t, foe);
    const item = smashItem(t.actor);
    const plan = compileAbility(item, { actor: t.actor });
    const axe = { name: "Greataxe", type: "melee", uuid: "Item.axe", actor: t.actor, system: { traits: { value: ["magical"] } } };
    posted.length = 0;
    await live.playAbility(item, plan, t, [foe]);
    assert.deepEqual(toggles, [["damage", "overhand-smash", "smash", true]]);
    await attack(t, foe, axe, "success");
    assert.equal(cards().length, 1, "the save card on the hit");
    assert.equal(cards()[0].flags[ID].card.plan.resolution.check.statistic, "fortitude");
    assert.equal(toggles.length, 1, "still on until the damage");
    await live.toggleAfterDamage({ actor: t.actor, flags: { pf2e: { context: { type: "damage-roll" } } } });
    assert.deepEqual(toggles.at(-1), ["damage", "overhand-smash", "smash", false]);
    // A miss: back at once, no card.
    posted.length = 0;
    await live.playAbility(item, plan, t, [foe]);
    await attack(t, foe, axe, "failure");
    assert.deepEqual([toggles.length, toggles.at(-1)[3], cards().length], [4, false, 0]);
    // The GM had it on already: nothing switched either way.
    t.actor.rollOptions.damage["overhand-smash"] = true;
    const before = toggles.length;
    await live.playAbility(item, plan, t, [foe]);
    await attack(t, foe, axe, "success");
    await live.toggleAfterDamage({ actor: t.actor, flags: { pf2e: { context: { type: "damage-roll" } } } });
    assert.equal(toggles.length, before);
    assert.equal(t.actor.rollOptions.damage["overhand-smash"], true);
});

test("Blood Draw: after a proboscis hit, on that creature, 1d6 for an animal, 1d4 otherwise; no hit just before, or another Strike between, refused", async () => {
    const fly = tokenOf("Fly", 0);
    const goat = tokenOf("Goat", 100, ["animal"]);
    const man = tokenOf("Man", 100, ["humanoid"]);
    scene.tokens.push(fly, goat, man);
    const item = { type: "action", name: "Blood Draw", uuid: null, actor: fly.actor, system: { slug: null, actionType: { value: "action" }, actions: { value: 1 }, traits: { value: [] }, rules: [], description: { value: DRAW } } };
    const plan = compileAbility(item, { actor: fly.actor });
    assert.deepEqual([plan.trigger.followUp.strike, plan.trigger.followUp.strict, plan.lockTargets, plan.byTrait], ["proboscis", true, true, { trait: "animal", formula: "1d6[bleed]" }]);
    const proboscis = { name: "Proboscis", type: "melee", uuid: "Item.prob", actor: fly.actor, system: { traits: { value: [] } } };
    const leg = { name: "Leg", type: "melee", uuid: "Item.leg", actor: fly.actor, system: { traits: { value: [] } } };
    const formula = (card) => card.flags[ID].card.plan.resolution.outcomes.success.damage.formulas[0].formula;
    posted.length = 0;
    await attack(fly, goat, proboscis, "success");
    await live.playAbility(item, plan, fly, [man]);
    assert.equal(cards().length, 1);
    assert.deepEqual([cards()[0].flags[ID].card.targets.map((t) => t.name), formula(cards()[0])], [["Goat"], "1d6[bleed]"]);
    // Used up: again with no new hit, refused.
    await live.playAbility(item, plan, fly, [goat]);
    assert.equal(cards().length, 1);
    assert.match(warns.at(-1), /can't be used now/);
    await attack(fly, man, proboscis, "criticalSuccess");
    await live.playAbility(item, plan, fly, []);
    assert.deepEqual([cards().length, cards()[1].flags[ID].card.targets.map((t) => t.name), formula(cards()[1])], [2, ["Man"], "1d4[bleed]"]);
    // A miss, or another Strike after the hit: refused.
    await attack(fly, man, proboscis, "failure");
    await live.playAbility(item, plan, fly, [man]);
    await attack(fly, man, proboscis, "success");
    await attack(fly, man, leg, "success");
    await live.playAbility(item, plan, fly, [man]);
    assert.equal(cards().length, 2);
});

// (Recheck 102) The victim found again; another token's or an earlier turn's hit refused; the save locked; the +8 back only after that Strike's
// own damage; failed toggles told; a replacement or the GM's sheet switch puts it back or cancels; a failed post keeps the hit.
test("recheck 102: Blood Draw victim swap, gone, twin, later turn, failed post; Overhand Smash lock, damage match, veto, replace, turn, cancel", async () => {
    const goat = tokenOf("Goat2", 100, ["animal"]);
    const man = tokenOf("Man2", 100, ["humanoid"]);
    const draw = async (mode) => {
        warns.length = 0; posted.length = 0;
        const fly = tokenOf(`Fly-${mode}`, 0);
        const twin = tokenOf(`Twin-${mode}`, 0); twin.actor = fly.actor;
        scene.tokens = [fly, twin, goat, man];
        setCombat([fly, twin, goat, man]);
        const item = { type: "action", name: "Blood Draw", uuid: null, actor: fly.actor, system: { slug: null, actionType: { value: "action" }, actions: { value: 1 }, traits: { value: [] }, rules: [], description: { value: DRAW } } };
        const plan = compileAbility(item, { actor: fly.actor });
        const original = goat.actor;
        await attack(fly, goat, { name: "Proboscis", type: "melee", uuid: "Item.prob2", actor: fly.actor, system: { traits: { value: [] } } }, "success");
        if (mode === "swap") goat.actor = man.actor;
        if (mode === "gone") scene.tokens = [fly, twin, man];
        if (mode === "later") game.combat.round++;
        const create = ChatMessage.create;
        if (mode === "nullPost") ChatMessage.create = async () => null;
        await live.playAbility(item, plan, mode === "twin" ? twin : fly, [man]);
        ChatMessage.create = create;
        if (mode === "nullPost") await live.playAbility(item, plan, fly, []);
        goat.actor = original;
        const card = cards()[0]?.flags[ID].card;
        return { targets: card?.targets.map((row) => row.actorUuid), warn: warns.at(-1) ?? "" };
    };
    for (const mode of ["swap", "gone"]) assert.match((await draw(mode)).warn, /isn't there any more/, mode);
    assert.match((await draw("twin")).warn, /not this token's/);
    assert.match((await draw("later")).warn, /earlier turn/);
    assert.deepEqual((await draw("nullPost")).targets, ["Actor.Goat2"]);

    const smash = async (mode) => {
        warns.length = 0; posted.length = 0;
        const { t, toggles } = volodmyra();
        t.actor.uuid += `.${mode}`;
        const twin = tokenOf("VTwin", 0); twin.actor = t.actor;
        scene.tokens = [t, twin, goat, man];
        setCombat([t, twin, goat, man]);
        const item = smashItem(t.actor);
        const plan = compileAbility(item, { actor: t.actor });
        const axe = { name: "Greataxe", type: "melee", uuid: "Item.axe2", actor: t.actor, system: { traits: { value: [] } } };
        const real = t.actor.toggleRollOption;
        t.actor.toggleRollOption = async (...args) => (mode === (args[3] ? "vetoOn" : "vetoOff") ? null : real(...args));
        const on = () => Boolean(t.actor.rollOptions.damage["overhand-smash"]);
        await live.playAbility(item, plan, t, [goat]);
        if (mode === "replace") { await live.playAbility({ ...item, name: "Other" }, { builtin: "strike-activity", strikeAssist: true, strike: "fist", gmText: "Fist" }, t, [goat]); return { on: on() }; }
        if (mode === "cancel") { t.actor.rollOptions.damage["overhand-smash"] = false; live.toggleChanged(t.actor); }
        if (mode === "turn") { game.combat.turn = 1; await live.togglesAtTurn(game.combat); return { on: on(), toggles }; }
        await attack(mode === "twin" ? twin : t, goat, axe, "success");
        const card = cards()[0];
        let refused = null;
        if (mode === "redirect" && card) { game.user.isSelf = true; card.getFlag = function (id, key) { return this.flags[id][key]; }; card.update = async function () { return this; }; await live.asGM(card, "targets", null, { targetUuids: [man.uuid] }).catch((error) => { refused = error.message; }); }
        const damage = (origin, target) => live.toggleAfterDamage({ actor: t.actor, token: t, flags: { pf2e: { origin: { uuid: origin }, context: { type: "damage-roll", target: { token: target } } } } });
        if (mode === "otherDamage") { await damage("Item.spell", man.uuid); const mid = on(); await damage(axe.uuid, goat.uuid); return { mid, on: on() }; }
        const before = on();
        await damage(axe.uuid, goat.uuid);
        return { before, on: on(), card: Boolean(card), save: card?.flags[ID].card.targets.map((row) => row.name), refused, warn: warns.join(" ") };
    };
    const redirect = await smash("redirect");
    assert.match(redirect.refused, /fixed/);
    assert.deepEqual(redirect.save, ["Goat2"]);
    assert.deepEqual(await smash("otherDamage"), { mid: true, on: false }, "a spell's damage leaves it; the greataxe's puts it back");
    const vetoOn = await smash("vetoOn");
    assert.match(vetoOn.warn, /couldn't be switched on/);
    const vetoOff = await smash("vetoOff");
    assert.deepEqual([vetoOff.on, /couldn't be switched back off/.test(vetoOff.warn)], [true, true]);
    assert.equal((await smash("replace")).on, false);
    assert.equal((await smash("turn")).on, false);
    const twin = await smash("twin");
    assert.equal(twin.card, false, "another token's Strike doesn't take it");
    const cancel = await smash("cancel");
    assert.deepEqual([cancel.card, cancel.on], [false, false], "switched off on the sheet: no save card");
    game.combat = null; game.combats = null;
});

// (Recheck 103) Re-arming keeps the new use; the binding without the module's toggle; the token's own encounter, not the viewed one; an ended
// encounter; two presses with a slow lookup; the flag saved before the toggle; reload recovery across unlinked tokens.
test("recheck 103: rearm, preset twin, other encounter viewed, ended encounter, duplicate press, flag veto, reload of an unlinked token", async () => {
    const goat = tokenOf("Goat3", 100, ["animal"]);
    const damage = (t, axe, target) => live.toggleAfterDamage({ actor: t.actor, token: t, flags: { pf2e: { origin: { uuid: axe.uuid }, context: { type: "damage-roll", target: { token: target.uuid } } } } });
    const setup = (mode) => {
        warns.length = 0; posted.length = 0;
        const { t, toggles } = volodmyra();
        t.actor.uuid += `.r103-${mode}`;
        const twin = tokenOf("VTwin3", 0); twin.actor = t.actor;
        scene.tokens = [t, twin, goat];
        const combat = setCombat([t, twin, goat]);
        const item = smashItem(t.actor);
        return { t, twin, toggles, combat, item, plan: compileAbility(item, { actor: t.actor }), axe: { name: "Greataxe", type: "melee", uuid: `Item.axe-${mode}`, actor: t.actor, system: { traits: { value: [] } } }, on: () => Boolean(t.actor.rollOptions.damage["overhand-smash"]) };
    };
    // Twice before the Strike: the second use's toggle and save stand.
    let s = setup("rearm");
    await live.playAbility(s.item, s.plan, s.t, [goat]);
    await live.playAbility(s.item, s.plan, s.t, [goat]);
    assert.equal(s.on(), true);
    await attack(s.t, goat, s.axe, "success");
    assert.equal(cards().length, 1);
    await damage(s.t, s.axe, goat);
    assert.equal(s.on(), false);
    // The GM had it on: the twin's Strike still doesn't take it, and it stays on.
    s = setup("preset");
    s.t.actor.rollOptions.damage["overhand-smash"] = true;
    await live.playAbility(s.item, s.plan, s.t, [goat]);
    await attack(s.twin, goat, s.axe, "success");
    assert.deepEqual([cards().length, s.on()], [0, true]);
    // Its own encounter moves on while another is viewed: dropped, back off.
    s = setup("away");
    await live.playAbility(s.item, s.plan, s.t, [goat]);
    game.combat = { id: "other", started: true, round: 4, turn: 2, combatants: [] };
    game.combats = [s.combat, game.combat];
    s.combat.turn = 1;
    await live.togglesAtTurn(s.combat);
    await attack(s.t, goat, s.axe, "success");
    assert.deepEqual([cards().length, s.on()], [0, false]);
    // A turn change in an unrelated encounter leaves it.
    s = setup("unrelated");
    await live.playAbility(s.item, s.plan, s.t, [goat]);
    const other = { id: "other2", started: true, round: 1, turn: 1, combatants: [] };
    game.combats = [s.combat, other];
    await live.togglesAtTurn(other);
    assert.equal(s.on(), true);
    await live.togglesAtTurn(s.combat, true);
    assert.equal(s.on(), false, "its own encounter ending puts it back");
    // The recovery flag can't be saved: no toggle, a warning.
    s = setup("flagVeto");
    s.item.setFlag = async () => null;
    await live.playAbility(s.item, s.plan, s.t, [goat]);
    assert.deepEqual([s.on(), /couldn't be switched on/.test(warns.join(" "))], [false, true]);
    // Reload: a flagged unlinked token's actor switched back off.
    s = setup("reload");
    const ghost = tokenOf("Ghost", 0);
    ghost.actorLink = false;
    ghost.actor.rollOptions = { damage: { "overhand-smash": true } };
    ghost.actor.toggleRollOption = async (domain, option, id, value) => { ghost.actor.rollOptions[domain][option] = value; };
    const flagged = smashItem(ghost.actor);
    flagged.flags[ID] = { armedToggle: { domain: "damage", option: "overhand-smash" } };
    ghost.actor.items = [flagged];
    const scenes = game.scenes;
    game.scenes = [{ tokens: [ghost] }];
    try { await live.togglesAfterReload(); } finally { game.scenes = scenes; }
    assert.deepEqual([ghost.actor.rollOptions.damage["overhand-smash"], flagged.flags[ID].armedToggle], [false, undefined]);
    // Blood Draw: an ended encounter refuses; two presses with a slow lookup post once.
    const fly = tokenOf("Fly3", 0);
    scene.tokens = [fly, goat];
    const combat = setCombat([fly, goat]);
    const item = { type: "action", name: "Blood Draw", uuid: null, actor: fly.actor, system: { slug: null, actionType: { value: "action" }, actions: { value: 1 }, traits: { value: [] }, rules: [], description: { value: DRAW } } };
    const plan = compileAbility(item, { actor: fly.actor });
    const prob = { name: "Proboscis", type: "melee", uuid: "Item.prob3", actor: fly.actor, system: { traits: { value: [] } } };
    posted.length = 0;
    await attack(fly, goat, prob, "success");
    combat.started = false;
    await live.playAbility(item, plan, fly, []);
    assert.match(warns.at(-1), /encounter that has ended/);
    combat.started = true;
    await attack(fly, goat, prob, "success");
    const lookup = globalThis.fromUuid;
    let calls = 0;
    globalThis.fromUuid = async (uuid) => { if (calls++ === 1) await new Promise((r) => setTimeout(r, 15)); return lookup(uuid); };
    try { await Promise.all([live.playAbility(item, plan, fly, []), live.playAbility(item, plan, fly, [])]); } finally { globalThis.fromUuid = lookup; }
    assert.equal(cards().length, 1);
    game.combat = null; game.combats = null;
});

// (Recheck 104) A hit whose damage is still unrolled: a new Smash, another activity, or another attack puts its bonus back first; a failed marker clear
// is told and retried, never switching off the GM's own later toggle; Blood Draw's hit dropped with its combatant, its turn checked after the lookup.
test("recheck 104: outstanding damage on rearm, another activity or another attack; stale marker retry; Blood Draw removal and a turn during lookup", async () => {
    const goat = tokenOf("Goat4", 100, ["animal"]);
    const man = tokenOf("Man4", 100, ["humanoid"]);
    const damage = (t, axe, target) => live.toggleAfterDamage({ actor: t.actor, token: t, flags: { pf2e: { origin: { uuid: axe.uuid }, context: { type: "damage-roll", target: { token: target.uuid } } } } });
    const setup = (mode) => {
        warns.length = 0; posted.length = 0;
        const { t } = volodmyra();
        t.actor.uuid += `.r104-${mode}`;
        scene.tokens = [t, goat, man];
        setCombat([t, goat, man]);
        const item = smashItem(t.actor);
        return { t, item, plan: compileAbility(item, { actor: t.actor }), axe: { name: "Greataxe", type: "melee", uuid: `Item.axe4-${mode}`, actor: t.actor, system: { traits: { value: [] } } }, on: () => Boolean(t.actor.rollOptions.damage["overhand-smash"]) };
    };
    for (const mode of ["newHit", "newMiss", "lateFirst", "other", "attack"]) {
        const s = setup(mode);
        await live.playAbility(s.item, s.plan, s.t, [goat]);
        await attack(s.t, goat, s.axe, "success");
        if (mode === "other") { await live.playAbility({ ...s.item, name: "Other" }, { builtin: "strike-activity", strikeAssist: true, strike: "fist", gmText: "Fist" }, s.t, [man]); assert.equal(s.on(), false, mode); continue; }
        if (mode === "attack") { await attack(s.t, man, s.axe, "success"); assert.equal(s.on(), false, mode); continue; }
        await live.playAbility(s.item, s.plan, s.t, [man]);
        assert.equal(s.on(), true, `${mode}: the new use's toggle`);
        if (mode === "lateFirst") { await damage(s.t, s.axe, goat); assert.equal(s.on(), true, "the first Strike's late damage doesn't end the second use"); }
        await attack(s.t, man, s.axe, mode === "newMiss" ? "failure" : "success");
        if (mode !== "newMiss") await damage(s.t, s.axe, man);
        assert.equal(s.on(), false, `${mode}: off at the end`);
        assert.equal(cards().length, mode === "newMiss" ? 1 : 2);
    }
    // The marker won't clear: told; the GM's own toggle later survives recovery; a later clear succeeds.
    const s = setup("stale");
    const unset = s.item.unsetFlag;
    s.item.unsetFlag = async () => null;
    await live.playAbility(s.item, s.plan, s.t, [goat]);
    await attack(s.t, goat, s.axe, "success");
    await damage(s.t, s.axe, goat);
    assert.match(warns.join(" "), /marker on Volodmyra couldn't be cleared/);
    s.t.actor.rollOptions.damage["overhand-smash"] = true;
    const actors = game.actors;
    game.actors = [s.t.actor]; s.t.actor.items.push(s.item);
    try { await live.togglesAfterReload(); } finally { game.actors = actors; }
    assert.equal(s.on(), true, "the GM's own toggle kept");
    s.item.unsetFlag = unset;
    await live.retryStaleFlags();
    assert.equal(s.item.flags[ID].armedToggle, undefined);
    // Blood Draw: its combatant removed (and back) drops the hit; a turn passing during the lookup refuses.
    const fly = tokenOf("Fly4", 0);
    scene.tokens = [fly, goat];
    const combat = setCombat([fly, goat]);
    const item = { type: "action", name: "Blood Draw", uuid: null, actor: fly.actor, system: { slug: null, actionType: { value: "action" }, actions: { value: 1 }, traits: { value: [] }, rules: [], description: { value: DRAW } } };
    const plan = compileAbility(item, { actor: fly.actor });
    const prob = { name: "Proboscis", type: "melee", uuid: "Item.prob4", actor: fly.actor, system: { traits: { value: [] } } };
    posted.length = 0;
    await attack(fly, goat, prob, "success");
    await live.dropCombatant({ tokenId: fly.id, parent: combat });
    await live.playAbility(item, plan, fly, []);
    assert.equal(cards().length, 0);
    await attack(fly, goat, prob, "success");
    const lookup = globalThis.fromUuid;
    globalThis.fromUuid = async (uuid) => { combat.round = 2; return lookup(uuid); };
    try { await live.playAbility(item, plan, fly, []); } finally { globalThis.fromUuid = lookup; }
    assert.deepEqual([cards().length, /earlier turn/.test(warns.at(-1))], [0, true]);
    game.combat = null; game.combats = null;
});

// (Recheck 105) A stale marker, then a fresh use of the same item: the retry leaves the fresh marker while its toggle is on.
test("recheck 105: a failed marker clear, a fresh use, then the retry — the fresh marker stays", async () => {
    const goat = tokenOf("Goat5", 100, ["animal"]);
    const { t } = volodmyra();
    t.actor.uuid += ".r105";
    scene.tokens = [t, goat];
    setCombat([t, goat]);
    const item = smashItem(t.actor);
    const plan = compileAbility(item, { actor: t.actor });
    const axe = { name: "Greataxe", type: "melee", uuid: "Item.axe5", actor: t.actor, system: { traits: { value: [] } } };
    const unset = item.unsetFlag;
    item.unsetFlag = async () => null;
    await live.playAbility(item, plan, t, [goat]);
    await attack(t, goat, axe, "failure");
    item.unsetFlag = unset;
    await live.playAbility(item, plan, t, [goat]);
    const fresh = item.flags[ID].armedToggle;
    await live.retryStaleFlags();
    assert.deepEqual([item.flags[ID].armedToggle, t.actor.rollOptions.damage["overhand-smash"]], [fresh, true]);
    game.combat = null; game.combats = null;
});

// (Recheck 106) Marker writes one at a time per item, by id: a vetoed fresh write never switches the bonus on behind a stale marker of the same
// option; a stale clear still in flight when a fresh use arms finishes first, and the fresh marker it can't name stays.
test("recheck 106: a vetoed fresh marker; a stale clear in flight during a fresh use", async () => {
    for (const mode of ["veto", "during"]) {
        const goat = tokenOf(`Goat6${mode}`, 100, ["animal"]);
        const { t } = volodmyra();
        t.actor.uuid += `.r106${mode}`;
        scene.tokens = [t, goat];
        setCombat([t, goat]);
        const item = smashItem(t.actor);
        const plan = compileAbility(item, { actor: t.actor });
        const axe = { name: "Greataxe", type: "melee", uuid: `Item.axe6${mode}`, actor: t.actor, system: { traits: { value: [] } } };
        const unset = item.unsetFlag.bind(item), set = item.setFlag.bind(item);
        item.unsetFlag = async () => null;
        await live.playAbility(item, plan, t, [goat]);
        const first = item.flags[ID].armedToggle.id;
        await attack(t, goat, axe, "failure");
        let retry;
        if (mode === "veto") { item.unsetFlag = unset; item.setFlag = async () => null; }
        else {
            let go; const gate = new Promise((resolve) => { go = resolve; });
            item.unsetFlag = async (...args) => { await gate; return unset(...args); };
            retry = live.retryStaleFlags();
            setTimeout(go, 20);
        }
        await live.playAbility(item, plan, t, [goat]);
        if (retry) await retry;
        else await live.retryStaleFlags();
        const now = item.flags[ID]?.armedToggle ?? null;
        const on = Boolean(t.actor.rollOptions.damage["overhand-smash"]);
        if (mode === "veto") assert.deepEqual([on, now], [false, null], mode);
        else assert.deepEqual([on, Boolean(now && now.id !== first)], [true, true], mode);
        item.setFlag = set; item.unsetFlag = unset;
        game.combat = null; game.combats = null;
    }
});

// (Recheck 107) A stale clear Foundry hasn't settled in 10 seconds: a fresh use's marker isn't written past it — the bonus stays off, the GM
// told to add it by hand; never on without its marker.
test("recheck 107: a marker clear outlasting 10 seconds — the fresh use fails closed", { timeout: 30000 }, async () => {
    const goat = tokenOf("Goat7", 100, ["animal"]);
    const { t } = volodmyra();
    t.actor.uuid += ".r107";
    scene.tokens = [t, goat];
    setCombat([t, goat]);
    const item = smashItem(t.actor);
    const plan = compileAbility(item, { actor: t.actor });
    const axe = { name: "Greataxe", type: "melee", uuid: "Item.axe7", actor: t.actor, system: { traits: { value: [] } } };
    const unset = item.unsetFlag.bind(item);
    item.unsetFlag = async () => null;
    await live.playAbility(item, plan, t, [goat]);
    await attack(t, goat, axe, "failure");
    warns.length = 0;
    let go; const gate = new Promise((resolve) => { go = resolve; });
    item.unsetFlag = async (...args) => { await gate; return unset(...args); };
    const retry = live.retryStaleFlags();
    const release = setTimeout(go, 10100);
    const toggle = t.actor.toggleRollOption;
    t.actor.toggleRollOption = async (...args) => { await new Promise((resolve) => setTimeout(resolve, 400)); return toggle(...args); };
    await live.playAbility(item, plan, t, [goat]);
    await retry; clearTimeout(release); go();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const on = Boolean(t.actor.rollOptions.damage["overhand-smash"]);
    assert.deepEqual([on, item.flags[ID]?.armedToggle ?? null], [false, null]);
    assert.match(warns.join(" "), /couldn't be switched on — add it to this Strike's damage by hand/);
    t.actor.toggleRollOption = toggle; item.unsetFlag = unset;
    game.combat = null; game.combats = null;
});
