// (Follow-up audit C1, 2026-12-20) Choices: Mirror Gaze, Join Us!, Inflict Lesser Warpwave ×2, Trick Item, Sprinkle Pixie Dust ×5, Cherub's Arrow,
// Eye Ray ×2 and Focused Apotheosis, read from their pack text (test/fixtures/choices-c1.json).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const ID = "pf2e-automatic-ability-resolution";
const FIX = JSON.parse(fs.readFileSync(new URL("./fixtures/choices-c1.json", import.meta.url)));
const posted = [];
const warns = [];
const users = [{ id: "gm", isGM: true }];
const scene = { uuid: "Scene.t", id: "t", grid: { size: 100, distance: 5 }, tokens: [] };
const tokenOf = (name, x = 100, ac = 25) => {
    const actor = { uuid: `Actor.${name}`, name, type: "npc", traits: new Set(), system: { attributes: { hp: { value: 30, max: 30 }, ac: { value: ac } } }, itemTypes: { action: [], condition: [], effect: [] }, conditions: { active: [] }, isOfType: (kind) => kind === "creature" };
    return { id: name, uuid: `Scene.t.Token.${name}`, name, x, y: 0, width: 1, height: 1, elevation: 0, disposition: -1, parent: scene, actor, document: null };
};
const items = new Map();
Object.assign(globalThis, {
    Hooks: { on() {}, callAll() {}, once() {} },
    ui: { notifications: { error() {}, warn: (text) => warns.push(text) } },
    game: { user: users[0], users: Object.assign(users, { activeGM: users[0] }), modules: { get: () => null }, messages: new Map(), time: { worldTime: 0 }, combat: null, combats: null },
    document: { getElementById: () => true, querySelectorAll: () => [] },
    canvas: { scene },
    Roll: class { constructor(formula) { this.formula = formula; } async evaluate() { return { total: 3 }; } },
    ChatMessage: { getWhisperRecipients: () => users, getSpeaker: () => ({ alias: "GM" }), create: async (data) => { posted.push(data); return { id: `m${posted.length}`, ...data }; } },
    fromUuidSync: () => null,
    fromUuid: async (uuid) => items.get(uuid) ?? [...scene.tokens, ...scene.tokens.map((token) => token.actor)].find((each) => each.uuid === uuid) ?? null
});
globalThis.foundry = { applications: { api: { DialogV2: { confirm: async () => false } } } };
const live = await import("../scripts/live.js");
const { pickWays } = await import("../src/live/random.js");
const { compileAbility } = await import("../src/compiler/index.js");
const cards = () => posted.filter((data) => data.flags?.[ID]?.card).map((data) => data.flags[ID].card);
const fresh = () => { posted.length = 0; warns.length = 0; };
const message = (data) => ({ id: data.id, ...data, flags: structuredClone(data.flags ?? {}), getFlag(scope, key) { return this.flags[scope]?.[key]; },
    async update(changes) { for (const [path, value] of Object.entries(changes)) { const keys = path.split("."); let at = this; for (const key of keys.slice(0, -1)) at = (at[key] ??= {}); at[keys.at(-1)] = value; } return this; } });

let round = 0;
function creature(name) {
    const fix = FIX[name];
    const t = tokenOf(`${fix.creature.replace(/\W+/g, "")}${++round}`, 0);
    t.actor.rollOptions = { all: {}, damage: {} };
    t.actor.items = [
        ...fix.strikes.map((strike) => ({ type: "melee", name: strike.name, system: { traits: { value: strike.traits }, damageRolls: Object.fromEntries(strike.damage.map((roll, index) => [index, roll])) } })),
        ...fix.others.map((other) => ({ type: "action", name: other.name, system: { description: { value: other.description }, actionType: { value: "action" } } }))
    ];
    t.actor.createEmbeddedDocuments = async (_type, list) => { t.actor.itemTypes.effect.push(...list); return list; };
    t.actor.deleteEmbeddedDocuments = async () => [];
    const item = { type: "action", id: `${name.replace(/\W+/g, "")}${round}`, name: name.split(" | ")[0], uuid: `Item.c1-${round}`, actor: t.actor, flags: {},
        getFlag(scope, key) { return this.flags[scope]?.[key]; }, async setFlag(scope, key, value) { (this.flags[scope] ??= {})[key] = value; },
        system: { slug: null, actionType: { value: fix.actionType }, actions: { value: fix.actions }, traits: { value: fix.traits }, rules: fix.rules, description: { value: fix.description } } };
    items.set(item.uuid, item);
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
const foes = (...names) => { const list = names.map((name, index) => { const token = tokenOf(name, 100 * (index + 1)); token.disposition = 1; return token; }); scene.tokens.push(...list); return list; };
const attack = (src, target, weapon, outcome, total = 30, natural = 10) => live.cardsForRiders({ token: src, actor: src.actor, rolls: [{ total, dice: [{ total: natural }] }], flags: { pf2e: { origin: { uuid: weapon.uuid }, context: { type: "attack-roll", target: { token: target?.uuid ?? null }, outcome, options: [] } } } });
const rows = (plan) => Object.fromEntries(Object.entries(plan.resolution.outcomes).map(([key, row]) => [key, [...row.effects.map((effect) => `${effect.slug}${effect.value ? ` ${effect.value}` : ""}${effect.duration ? ` ${effect.duration.value} ${effect.duration.unit} ${effect.duration.expiry}/${effect.duration.anchor}` : ""}`), ...(row.modifiers ?? []).map((each) => `${each.selector} ${each.value} ${each.type}`)]]));
const said = (plan, key = "failure") => (plan.resolution.outcomes[key].manualInstructions ?? []).join(" ");
const way = (plan, name) => plan.modes.find((mode) => mode.name === name).plan;

test("Mirror Gaze: the GM picks the past or the future; the past's stupefied lasts to the end of the creature's turns and drops by 1, the future's later save told", () => {
    const { plan } = creature("Mirror Gaze | Madam Skerzana");
    assert.deepEqual([plan.builtin, plan.modes.map((mode) => mode.name)], ["modes", ["Past", "Future"]]);
    const past = way(plan, "Past"), future = way(plan, "Future");
    for (const each of [past, future]) assert.deepEqual([each.resolution.check.statistic, each.resolution.check.against.value, each.targeting.range, each.recipient.count], ["will", 26, "30 feet", 1]);
    assert.deepEqual(rows(past), { criticalSuccess: [], success: [], failure: ["stupefied 1 1 rounds turn-end/target-turn"], criticalFailure: ["stupefied 2 2 rounds turn-end/target-turn"] });
    assert.match(said(past, "criticalFailure"), /its stupefied 2 drops by 1 at the end of each of its turns/);
    assert.equal(said(past), "");
    assert.deepEqual(rows(future), { criticalSuccess: [], success: [], failure: ["frightened 1"], criticalFailure: ["frightened 2"] });
    assert.match(said(future), /^Later: When that PC encounters that Arudora later in the campaign, they must attempt a new DC 26 Will save/);
});

test("Join Us!: the d6 picks the revelry, each its Will 24 save — enfeebled, stupefied or clumsy 1 (2 on a critical failure) for 1 hour; the replacing condition and off-guard told", () => {
    const { plan } = creature("Join Us! | Ghostly Guest");
    assert.deepEqual([plan.random, plan.modes.map((mode) => [mode.name, mode.faces])], [{ formula: "1d6", times: 1, gm: true }, [["1–2: Dancing", [1, 2]], ["3–4: Drinking", [3, 4]], ["5–6: Eating", [5, 6]]]]);
    for (const [name, slug] of [["1–2: Dancing", "enfeebled"], ["3–4: Drinking", "stupefied"], ["5–6: Eating", "clumsy"]]) {
        const each = way(plan, name);
        assert.deepEqual([each.resolution.check.statistic, each.resolution.check.against.value, each.targeting.range], ["will", 24, "touch"]);
        assert.deepEqual(rows(each), { criticalSuccess: [], success: [], failure: [`${slug} 1 1 hours turn-start/effect-start`], criticalFailure: [`${slug} 2 1 hours turn-start/effect-start`] });
    }
    assert.equal(plan.showNotes, true);
    assert.match(plan.notes.join(" "), /Flies to a space adjacent/);
    assert.match(plan.notes.join(" "), /the new one replaces it — remove the old one, and it's Off-Guard for 1 round/);
});

test("Inflict Lesser Warpwave: its own d8 table on a failed save (the critical failure's higher value), row 2's Hit Points told, no printed duration", () => {
    for (const [key, dc] of [["Inflict Lesser Warpwave | Thick Pelagastr Tail", 22], ["Inflict Lesser Warpwave | Pelagastr Tail", 20]]) {
        const { plan } = creature(key);
        assert.deepEqual([plan.random, plan.modes.length, plan.modes.map((mode) => mode.faces[0])], [{ formula: "1d8", times: 1 }, 8, [1, 2, 3, 4, 5, 6, 7, 8]]);
        assert.deepEqual(plan.modes.map((mode) => rows(mode.plan).failure.join("+")), ["clumsy 1", "off-guard", "dazzled", "enfeebled 1", "immobilized", "quickened", "slowed 1", "stupefied 1"]);
        assert.deepEqual(plan.modes.map((mode) => rows(mode.plan).criticalFailure.join("+")), ["clumsy 2", "off-guard", "dazzled", "enfeebled 2", "immobilized", "quickened", "slowed 1", "stupefied 2"]);
        for (const mode of plan.modes) assert.deepEqual([mode.plan.resolution.check.statistic, mode.plan.resolution.check.against.value, mode.plan.targeting.range], ["fortitude", dc, "30 feet"]);
        assert.match(said(plan.modes[1].plan), /also regains 1d6 Hit Points — roll 1d6 and heal it by hand/);
        assert.match(said(plan.modes[5].plan), /Step, Stride, or Strike only/);
        assert.match(plan.notes.join(" "), /isn't printed — the GM ends it/);
    }
});

test("Trick Item: a way for each item — its Religion check against that item's DC, on itself, each degree's words (a critical success as a success)", () => {
    const { plan } = creature("Trick Item | Abridan Ashau");
    assert.deepEqual(plan.modes.map((mode) => [mode.name, mode.plan.resolution.check.statistic, mode.plan.resolution.check.against.value]), [["Major Staff of Healing", "religion", 30], ["Scroll of Blindness", "religion", 20], ["Scroll of Crisis of Faith", "religion", 20], ["Scroll of Heal", "religion", 26], ["Scroll of Flame Strike", "religion", 26], ["Scroll of Sound Burst", "religion", 23]]);
    const each = plan.modes[0].plan;
    assert.deepEqual([each.targeting.target, each.lockTargets], ["self", true]);
    assert.match(said(each, "criticalSuccess"), /For the rest of his turn/);
    assert.equal(said(each, "criticalSuccess"), said(each, "success"));
    assert.match(said(each, "failure"), /can try again on subsequent turns/);
    assert.match(said(each, "criticalFailure"), /until his next daily preparation/);
});

test("Sprinkle Pixie Dust: each effect at the creature the arrow hits — its spell at the DC (and rank), basic damage or failure results; a critical hit asked, one degree worse", () => {
    const expected = {
        "Sprinkle Pixie Dust | Pin Tingwheely": [["Befuddlement", "save"], ["Charm", "cast", 4, 26], ["Memory Loss", "save"], ["Reckless Pride", "cast", null, 26]],
        "Sprinkle Pixie Dust | Pixie (PFS 2-00)": [["Charm", "cast", null, 21], ["Memory Loss", "save"], ["Sleep", "cast", 3, 21], ["Subdual", "save"]],
        "Sprinkle Pixie Dust | Pixie": [["Charm", "cast", null, 21], ["Memory Loss", "save"], ["Sleep", "cast", 3, 21], ["Subdual", "save"]],
        "Sprinkle Pixie Dust | Shadebound Pixie Guard": [["Confusion", "save"], ["Shadow Shroud", "save"], ["Supernatural Chill", "save"]],
        "Sprinkle Pixie Dust | Sylvarindarian": [["Charm", "cast", null, 25], ["Memory Loss", "save"], ["Subdual", "save"]]
    };
    for (const [key, ways] of Object.entries(expected)) {
        const { plan } = creature(key);
        assert.deepEqual(plan.modes.map((mode) => [mode.name, mode.plan.builtin === "cast-spell" ? "cast" : "save", ...(mode.plan.builtin === "cast-spell" ? [mode.plan.rank, mode.plan.dc] : [])]), ways, key);
        for (const mode of plan.modes) {
            if (mode.plan.builtin === "cast-spell") { assert.match(mode.plan.notes.join(" "), /one degree worse — adjust the spell's result by hand/); continue; }
            assert.deepEqual([mode.plan.resolution.check.statistic, mode.plan.targeting.target], ["will", "the creature the arrow hits"], `${key} ${mode.name}`);
            // (Recheck C1: asked once as the way is picked — the picker's critical, not the save's own question.)
            assert.equal(mode.plan.resolution.degreeAdjustment, undefined);
            assert.deepEqual(mode.plan.recipient, { count: 1, living: false, within: null });
        }
        assert.deepEqual([plan.critical, plan.recipient], [{ question: "Was the arrow a critical hit? (Its save is one degree worse.)", worse: true }, { count: 1, living: false, within: null }], key);
        assert.match(plan.notes[0], /the arrow deals no damage/);
    }
    const pin = creature("Sprinkle Pixie Dust | Pin Tingwheely").plan;
    assert.deepEqual(rows(way(pin, "Befuddlement")).failure, ["stupefied 1 1 minutes turn-start/effect-start"]);
    assert.deepEqual(rows(way(pin, "Befuddlement")).criticalFailure, ["stupefied 2 1 minutes turn-start/effect-start"]);
    assert.match(said(way(pin, "Memory Loss")), /loses the last 5 minutes of its memory/);
    const pixie = creature("Sprinkle Pixie Dust | Pixie (PFS 2-00)").plan;
    assert.deepEqual([way(pixie, "Subdual").resolution.check.basic, way(pixie, "Subdual").resolution.sharedDamage.components.map((each) => each.formula)], [true, ["4d6[mental]"]]);
    // (Recheck C1: each way's printed traits on its save and its damage.)
    const core = creature("Sprinkle Pixie Dust | Pixie").plan;
    assert.deepEqual([way(core, "Subdual").resolution.check.traits, way(core, "Subdual").damageOptions], [["mental", "nonlethal"], ["item:trait:mental", "item:trait:nonlethal"]]);
    assert.deepEqual([way(core, "Sleep").traits, way(pixie, "Subdual").resolution.check.traits], [["incapacitation", "mental", "sleep"], ["enchantment", "mental", "nonlethal"]]);
    const guard = creature("Sprinkle Pixie Dust | Shadebound Pixie Guard").plan;
    for (const key of ["criticalSuccess", "success", "failure", "criticalFailure"]) assert.match(said(way(guard, "Confusion"), key), /4th-rank confusion spell — that spell's result for this save's degree, by hand/);
    assert.deepEqual([way(guard, "Supernatural Chill").resolution.check.statistic, way(guard, "Supernatural Chill").resolution.sharedDamage.components[0].formula], ["will", "5d6[cold]"]);
    assert.match(way(guard, "Supernatural Chill").notes.join(" "), /basic Fortitude save; its own save tag and the ability's opening say Will/);
    assert.deepEqual(creature("Sprinkle Pixie Dust | Sylvarindarian").plan.modes[2].plan.resolution.sharedDamage.components[0].formula, "6d6[mental]");
});

test("Cherub's Arrow: four effects at Will 16, a critical hit's –2 asked; the card refuses the same effect twice in a row", async () => {
    users[0].isSelf = true;
    try {
        const c = creature("Cherub’s Arrow | Cherub");
        const { plan } = c;
        assert.deepEqual(plan.modes.map((mode) => mode.name), ["Delight", "Love", "Peace", "Regret"]);
        for (const mode of plan.modes) assert.deepEqual([mode.plan.resolution.check.against.value, mode.plan.resolution.attackAdjustment, mode.plan.recipient], [16, undefined, { count: 1, living: false, within: 30 }]);
        assert.deepEqual(plan.critical, { question: "Was the arrow a critical hit? (–2 to the save.)", penalty: 2 });
        assert.deepEqual(way(plan, "Love").resolution.check.traits, ["visual"]);
        assert.deepEqual(rows(way(plan, "Delight")).failure, ["off-guard 1 rounds turn-start/source-turn"]);
        assert.deepEqual(rows(way(plan, "Love")).failure, ["fascinated 1 minutes turn-start/effect-start"]);
        assert.match(said(way(plan, "Love")), /by a second, non-cherub creature within 30 feet/);
        assert.deepEqual(rows(way(plan, "Peace")).failure, ["attack-roll -1 status"]);
        assert.deepEqual(rows(way(plan, "Regret")), { criticalSuccess: [], success: [], failure: ["sickened 1"], criticalFailure: ["sickened 2"] });
        assert.deepEqual(plan.history, { noRepeat: "use" });
        const [a] = foes("CherubFoe");
        const pick = async (index) => { fresh(); await live.playAbility(c.item, plan, c.t, [a]); const picker = message(posted.find((data) => data.flags?.[ID]?.card?.kind === "modes")); await live.asGM(picker, "mode", null, { mode: index }); return picker.flags[ID].card; };
        assert.equal((await pick(0)).kind, "resolve");
        await assert.rejects(pick(0), /can't pick Delight twice in a row/);
        assert.equal((await pick(1)).kind, "resolve");
        assert.equal((await pick(0)).kind, "resolve");
        assert.equal(c.item.flags[ID].modeHistory.last, "Delight");
    } finally { users[0].isSelf = undefined; }
});

test("Eye Ray: cold, electricity or fire on the eye ray Strike's hit (doubled on a critical hit), or Petrify at rank 6, DC 26 — picked after that hit; not an option used last round; after all four, 1d4 rounds", async () => {
    users[0].isSelf = true;
    try {
        for (const key of ["Eye Ray | Retriever", "Eye Ray | Runt Retriever"]) {
            const c = creature(key);
            const { plan } = c;
            assert.deepEqual(plan.modes.map((mode) => [mode.name, mode.plan.builtin, mode.plan.builtin === "strike-activity" ? mode.plan.onHit.damage[0] : `${mode.plan.spell.name} ${mode.plan.rank} ${mode.plan.dc}`]),
                [["Cold", "strike-activity", "(2d12+13)[cold]"], ["Electricity", "strike-activity", "(2d12+13)[electricity]"], ["Fire", "strike-activity", "(2d12+13)[fire]"], ["Petrification", "cast-spell", "Petrify 6 26"]]);
            assert.deepEqual([plan.history, plan.afterHit], [{ noRepeat: "round", cycle: { count: 4, recharge: "1d4" } }, { strike: "eye ray", within: 60, foe: true }]);
        }
        const c = creature("Eye Ray | Retriever");
        const ray = c.weapon("Eye Ray", true);
        const [a] = foes("RayFoe");
        const encounter = { id: "ray", started: true, round: 1, turn: 0, combatants: [{ token: c.t, initiative: 10 }] };
        game.combats = [encounter];
        game.combat = encounter;
        const use = async () => { await live.playAbility(c.item, c.plan, c.t, [a]); const data = posted.filter((each) => each.flags?.[ID]?.card?.kind === "modes").at(-1); return data ? message({ ...data, id: `ray${posted.length}` }) : null; };
        const pick = async (index, outcome = "success") => { fresh(); await attack(c.t, a, ray, outcome); const picker = await use(); if (!picker) return null; await live.asGM(picker, "mode", null, { mode: index }); return picker; };
        // (No Strike just before, no picker.)
        fresh();
        assert.equal(await use(), null);
        assert.match(warns.join(" "), /roll its eye ray Strike first/);
        // (Recheck C1 2: the picker becomes the damage card — one card for the hit.)
        const crit = await pick(0, "criticalSuccess");
        assert.equal(cards().filter((card) => card.kind === "resolve").length, 0);
        assert.deepEqual([crit.flags[ID].card].map((card) => [card.targets.map((target) => target.name), card.targets[0].degree, card.plan.resolution.outcomes.criticalSuccess.damage.formulas.map((each) => each.formula)]), [[["RayFoe"], "criticalSuccess", ["2*(2d12+13)[cold]"]]]);
        // (A miss: no picker, nothing spent.)
        assert.equal(await pick(1, "failure"), null);
        assert.match(warns.join(" "), /didn't hit/);
        await pick(2);
        encounter.round = 2;
        await assert.rejects(pick(0), /used Cold last round/);
        await assert.rejects(pick(2), /used Fire last round/);
        await pick(1);
        encounter.round = 3;
        await pick(0);
        assert.equal(c.t.actor.itemTypes.effect.length, 0, "three of four: nothing yet");
        await pick(3);
        assert.deepEqual(c.item.flags[ID].modeHistory.used, []);
        assert.equal(c.t.actor.itemTypes.effect.length, 1, "the 1d4 rounds started");
    } finally { users[0].isSelf = undefined; game.combat = null; game.combats = null; }
});

test("Focused Apotheosis: a way for each count of knives, black spore or apotheosis knife — that many attacks, 2d6 void per extra knife, persistent void on a critical hit, the knife's damage on a failure", async () => {
    const c = creature("Focused Apotheosis | Ziberae");
    const { plan } = c;
    assert.deepEqual(plan.modes.map((mode) => [mode.name, mode.plan.strike, mode.plan.countsAs, mode.plan.onHit.damage.join("+")]), [
        ["4 knives", "black spore knife", 4, "6d6[void]"], ["3 knives", "black spore knife", 3, "4d6[void]"], ["2 knives", "black spore knife", 2, "2d6[void]"], ["1 knife", "black spore knife", 1, ""],
        ["4 knives (apotheosis knife in place of one)", "apotheosis knife", 4, "6d6[void]"], ["3 knives (apotheosis knife in place of one)", "apotheosis knife", 3, "4d6[void]"], ["2 knives (apotheosis knife in place of one)", "apotheosis knife", 2, "2d6[void]"], ["1 knife (apotheosis knife in place of one)", "apotheosis knife", 1, ""]]);
    assert.deepEqual(plan.modes[0].plan.onHit.criticalDamage, ["4d6[persistent,void]"]);
    assert.deepEqual(plan.modes[0].plan.onHit.missDamage, ["3d4+18[piercing]"]);
    assert.deepEqual(plan.modes[4].plan.onHit.missDamage, ["1d4[spirit]", "1d6[persistent,bleed]", "4d4+15[piercing]"]);
    const [a] = foes("KnifeFoe");
    const knife = c.weapon("Black Spore Knife");
    // (Recheck C1: its critical row prints its own extra dice — "(typically 6d6)" — not doubled; PF2e doubles the Strike's own damage.)
    for (const [outcome, success, critical, failure] of [["criticalSuccess", ["6d6[void]"], ["6d6[void]", "4d6[persistent,void]"], ["3d4+18[piercing]"]], ["failure", ["6d6[void]"], ["6d6[void]", "4d6[persistent,void]"], ["3d4+18[piercing]"]]]) {
        fresh();
        await live.playAbility(c.item, plan.modes[0].plan, c.t, [a]);
        await attack(c.t, a, knife, outcome);
        const card = cards().find((each) => each.kind === "resolve");
        assert.ok(card, outcome);
        const formulas = (key) => (card.plan.resolution.outcomes[key].damage.formulas ?? []).map((each) => each.formula);
        assert.deepEqual([formulas("success"), formulas("criticalSuccess"), formulas("failure"), formulas("criticalFailure")], [success, critical, failure, []], outcome);
    }
});

test("Join Us! and Inflict Lesser Warpwave at the table: the die's row becomes that row's save card at the creature targeted", async () => {
    for (const [key, name, slug] of [["Join Us! | Ghostly Guest", "Join Us!", "stupefied"], ["Inflict Lesser Warpwave | Pelagastr Tail", "Inflict Lesser Warpwave", "dazzled"]]) {
        fresh();
        const c = creature(key);
        const [a] = foes(`Rolled${round}`);
        // (As the sheet's use does — scripts/live.js cardForAbility: the die rolled, the way it picks played at the creature targeted.)
        const picks = await pickWays(c.plan, async (formula) => { assert.match(formula, /^1d[68]$/); return 3; });
        assert.equal(picks.length, 1);
        await live.playAbility(c.item, { ...picks[0].way.plan, lockTargets: true }, c.t, [a]);
        const card = cards().find((each) => each.kind === "resolve");
        assert.ok(card, key);
        assert.deepEqual([card.ability.name, card.targets.map((target) => target.name), card.plan.resolution.outcomes.failure.effects.map((effect) => effect.slug)], [name, [a.name], [slug]], key);
    }
});

// (Recheck C1, Astra's hold on 1073fb8.)
test("Recheck C1, Eye Ray: the creature's own encounter rounds (another one viewed), every option of its round before, a removed ability, an ally or a creature out of range refused, Petrification at the creature hit", async () => {
    users[0].isSelf = true;
    try {
        const c = creature("Eye Ray | Retriever");
        const ray = c.weapon("Eye Ray", true);
        const [a] = foes("RayFoe2");
        const own = { id: "own", started: true, round: 1, turn: 0, combatants: [{ token: c.t, initiative: 10 }] };
        game.combats = [own];
        game.combat = { id: "viewed", started: true, round: 7, turn: 0, combatants: [] };
        const use = async () => { await live.playAbility(c.item, c.plan, c.t, [a]); const data = posted.filter((each) => each.flags?.[ID]?.card?.kind === "modes").at(-1); return data ? message({ ...data, id: `r${posted.length}${round}` }) : null; };
        const pick = async (index, target = a) => { fresh(); await attack(c.t, target, ray, "success"); const picker = await use(); if (!picker) return null; await live.asGM(picker, "mode", null, { mode: index }); return picker; };
        await pick(0);
        await pick(2);
        own.round = 2;
        await assert.rejects(pick(0), /used Cold last round/);
        await assert.rejects(pick(2), /used Fire last round/);
        // (Petrification: its cast card names the creature hit.)
        const cast = await pick(3);
        assert.equal(cast.flags[ID].card.kind, "cast");
        assert.match(cast.flags[ID].card.warning, /At RayFoe2, the creature its Eye Ray Strike hit — target only it when you cast/);
        // (An ally, or an enemy past 60 feet: no picker.)
        const [ally] = foes("RayAlly");
        ally.disposition = c.t.disposition;
        assert.equal(await pick(1, ally), null);
        assert.match(warns.join(" "), /isn't an enemy/);
        a.x = 1400;
        assert.equal(await pick(1), null);
        assert.match(warns.join(" "), /within 60 feet/);
        a.x = 100;
        // (The ability gone from the sheet once the picker is up: nothing picked, nothing spent.)
        fresh();
        await attack(c.t, a, ray, "success");
        const picker = await use();
        items.delete(c.item.uuid);
        await assert.rejects(live.asGM(picker, "mode", null, { mode: 1 }), /isn't on .* any more/);
        assert.equal(picker.flags[ID].card.status, "choose");
    } finally { users[0].isSelf = undefined; game.combat = null; game.combats = null; }
});

test("Recheck C1, Cherub's Arrow and Pixie Dust: one creature (the cherub's within 30 feet), spent only once its card is there — a refused target, a refused card write or a refused flag write — one pick at a time", async () => {
    users[0].isSelf = true;
    try {
        const c = creature("Cherub’s Arrow | Cherub");
        const [a, b] = foes("ArrowA", "ArrowB");
        let id = 0;
        const open = async (targets = [a]) => { await live.playAbility(c.item, c.plan, c.t, targets); const data = posted.filter((each) => each.flags?.[ID]?.card?.kind === "modes").at(-1); return data ? message({ ...data, id: `c${++id}` }) : null; };
        const choose = async (picker, index) => { try { await live.asGM(picker, "mode", null, { mode: index }); return `${picker.flags[ID].card.kind}/${picker.flags[ID].card.status}`; } catch (error) { return error.message; } };
        fresh();
        assert.equal(await open([a, b]), null);
        assert.match(warns.join(" "), /target exactly one/);
        a.x = 700;
        assert.equal(await open(), null);
        assert.match(warns.join(" "), /within 30 feet/);
        a.x = 100;
        // (The card's write refused: nothing spent — Delight again is fine.)
        const vetoed = await open();
        vetoed.update = async () => null;
        assert.match(await choose(vetoed, 0), /wasn't saved/);
        assert.equal(await choose(await open(), 0), "resolve/open");
        // (Two at once: one after the other — the second refused.)
        const [x, y] = [await open(), await open()];
        assert.deepEqual(await Promise.all([choose(x, 1), choose(y, 1)]), ["resolve/open", "Cherub’s Arrow can't pick Love twice in a row — pick another."]);
        // (The flag's write refused: this client's copy, newer, still counts.)
        c.item.setFlag = async () => null;
        assert.equal(await choose(await open(), 2), "resolve/open");
        assert.match(await choose(await open(), 2), /can't pick Peace twice in a row/);
        // (Pixie Dust's spell: one creature too.)
        const p = creature("Sprinkle Pixie Dust | Pixie");
        const [d, e] = foes("DustA", "DustB");
        fresh();
        await live.playAbility(p.item, p.plan, p.t, [d, e]);
        assert.equal(posted.length, 0);
        assert.match(warns.join(" "), /target exactly one/);
    } finally { users[0].isSelf = undefined; }
});

test("Recheck C1, the arrow's critical hit: asked once as the way is picked — the cherub's save rolled at –2 with its visual trait, the pixie's Subdual one degree worse at Apply with its mental and nonlethal traits", async () => {
    users[0].isSelf = true;
    const asked = [];
    foundry.applications.api.DialogV2.confirm = async ({ content }) => { asked.push(content); return true; };
    game.pf2e = { Modifier: class { constructor(data) { Object.assign(this, data); } } };
    const { resolveSave } = await import("../../pf2e-resolution-core/src/index.js");
    try {
        for (const [key, name] of [["Cherub’s Arrow | Cherub", "Love"], ["Sprinkle Pixie Dust | Pixie", "Subdual"]]) {
            fresh();
            asked.length = 0;
            const c = creature(key);
            const [a] = foes(`Crit${name}`);
            const rolled = [];
            a.actor.getStatistic = () => ({ roll: async (options) => { rolled.push(options); return null; } });
            await live.playAbility(c.item, c.plan, c.t, [a]);
            const picker = message({ ...posted.find((data) => data.flags?.[ID]?.card?.kind === "modes"), id: `crit${name}` });
            await live.asGM(picker, "mode", null, { mode: c.plan.modes.findIndex((mode) => mode.name === name) });
            const state = picker.flags[ID].card;
            await live.asGM(picker, "roll", state.targets[0].id, {}).catch(() => null);
            assert.equal(asked.length, 1, name);
            const roll = rolled[0];
            if (name === "Love") assert.deepEqual([roll.modifiers.map((each) => each.modifier), roll.extraRollOptions], [[-2], ["item:trait:visual"]]);
            else assert.deepEqual([roll.modifiers, roll.extraRollOptions], [undefined, ["item:trait:mental", "item:trait:nonlethal"]]);
            state.targets[0].degree = "success";
            let resolved = null;
            game.modules.get = (id) => (id === "pf2e-resolution-core" ? { api: { registry: { resolve: async (plan, context, io) => { resolved = await resolveSave(plan, context, io); throw new Error("stop"); } } } } : null);
            await assert.rejects(live.asGM(picker, "apply", null, {}), /stop/);
            assert.equal(asked.length, 1, `${name}: not asked again`);
            const degree = Object.values(resolved.degrees ?? resolved.rolls ?? {})[0];
            assert.equal(typeof degree === "string" ? degree : degree?.degree, name === "Love" ? "success" : "failure", name);
        }
    } finally { users[0].isSelf = undefined; foundry.applications.api.DialogV2.confirm = async () => false; game.modules.get = () => null; }
});

test("Recheck C1 2, Eye Ray: one card for one hit (a refused or failed write left to pick again, spent once), that hit's creature and source and turn for every way, PF2e's alliances, a hidden creature's card the GMs'", async () => {
    users[0].isSelf = true;
    try {
        const run = async (mode) => {
            fresh();
            const c = creature("Eye Ray | Retriever");
            const ray = c.weapon("Eye Ray", true);
            const [a, b] = foes("SecretBob", "Other");
            const own = { id: `own${round}`, started: true, round: 1, turn: 0, combatants: [{ token: c.t, initiative: 10 }] };
            game.combats = [own];
            game.combat = own;
            c.t.actor.alliance = "opposition";
            a.actor.alliance = mode === "ally" ? "opposition" : "party";
            if (mode === "enemy") a.disposition = c.t.disposition;
            await attack(c.t, a, ray, "success");
            await live.playAbility(c.item, c.plan, c.t, [a]);
            const data = posted.find((each) => each.flags?.[ID]?.card?.kind === "modes");
            if (!data) return { c, picker: null };
            const picker = message({ ...data, id: `${mode}${round}` });
            if (mode === "late") own.round++;
            if (mode === "sourceGone") scene.tokens = [a, b];
            if (mode === "swap") a.actor = b.actor;
            if (mode === "hide" || mode === "hideP") a.hidden = true;
            const press = async (index) => { try { await live.asGM(picker, "mode", null, { mode: index }); return picker.flags[ID].card.kind; } catch (error) { return error.message; } };
            return { c, picker, press };
        };
        for (const mode of ["veto", "throw"]) {
            const { c, picker, press } = await run(mode);
            const update = picker.update;
            picker.update = async () => { if (mode === "throw") throw new Error("write failed"); return null; };
            assert.match(await press(0), mode === "throw" ? /write failed/ : /wasn't saved/);
            assert.equal(c.item.flags[ID]?.modeHistory, undefined, `${mode}: nothing spent`);
            picker.update = update;
            assert.equal(await press(0), "resolve");
            assert.equal(await press(0), "resolve", "the picker is the card now — nothing more");
            assert.equal(cards().filter((card) => card.kind === "resolve").length, 0, `${mode}: no second card`);
            assert.equal(c.item.flags[ID].modeHistory.last, "Cold");
        }
        for (const [mode, index, said] of [["late", 0, /earlier turn/], ["swap", 0, /isn't there as that creature/], ["swap", 3, /isn't there as that creature/], ["sourceGone", 0, /isn't on the scene as that creature/]]) {
            const { c, press } = await run(mode);
            assert.match(await press(index), said, mode);
            assert.equal(c.item.flags[ID]?.modeHistory, undefined, `${mode}: nothing spent`);
        }
        assert.equal((await run("ally")).picker, null);
        assert.match(warns.join(" "), /isn't an enemy/);
        assert.ok((await run("enemy")).picker, "opposite alliances, the same disposition: an enemy");
        for (const [mode, index] of [["hide", 0], ["hideP", 3]]) {
            const { picker, press } = await run(mode);
            assert.ok(["resolve", "cast"].includes(await press(index)), mode);
            assert.deepEqual([picker.whisper, picker.flags[ID].card.gmOnly], [["gm"], true], mode);
        }
    } finally { users[0].isSelf = undefined; game.combat = null; game.combats = null; }
});

test("Recheck C1 3: history by the card read back — a write that landed and then threw counts once, one that changed nothing stays to pick again (Eye Ray Cold and Petrification, Cherub's Arrow)", async () => {
    users[0].isSelf = true;
    try {
        for (const [key, index] of [["Eye Ray | Retriever", 0], ["Eye Ray | Retriever", 3], ["Cherub’s Arrow | Cherub", 0]]) {
            for (const mode of ["late", "unchanged"]) {
                fresh();
                const c = creature(key);
                const [a] = foes(`Hist${round}`);
                const own = { id: `h${round}`, started: true, round: 1, turn: 0, combatants: [{ token: c.t, initiative: 10 }] };
                game.combats = [own];
                game.combat = own;
                if (/Eye Ray/.test(key)) await attack(c.t, a, c.weapon("Eye Ray", true), "success");
                await live.playAbility(c.item, c.plan, c.t, [a]);
                const picker = message({ ...posted.find((each) => each.flags?.[ID]?.card?.kind === "modes"), id: `h${mode}${round}` });
                const update = picker.update;
                picker.update = mode === "late" ? async function (changes) { await update.call(this, changes); throw new Error("write reported a failure"); } : async function () { return this; };
                await assert.rejects(live.asGM(picker, "mode", null, { mode: index }), mode === "late" ? /write reported a failure/ : /wasn't saved/);
                const spent = c.item.flags[ID]?.modeHistory?.last ?? null;
                assert.equal(spent, mode === "late" ? c.plan.modes[index].name : null, `${key} ${index} ${mode}`);
                assert.equal(picker.flags[ID].card.kind === "modes", mode === "unchanged", `${key} ${index} ${mode}: the picker`);
            }
        }
    } finally { users[0].isSelf = undefined; game.combat = null; game.combats = null; }
});
