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
const smashItem = (actor, rules = SMASH_RULES) => ({ type: "action", id: "smash", name: "Overhand Smash", uuid: null, actor, system: { slug: null, actionType: { value: "action" }, actions: { value: 2 }, traits: { value: [] }, rules, description: { value: SMASH } } });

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
