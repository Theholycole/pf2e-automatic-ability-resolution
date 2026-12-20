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
            assert.deepEqual(mode.plan.resolution.degreeAdjustment, { predicate: { kind: "gm-confirmed", question: "Was the arrow a critical hit? (Its save is one degree worse.)" }, map: { criticalSuccess: "success", success: "failure", failure: "criticalFailure", criticalFailure: "criticalFailure" } });
        }
        assert.match(plan.notes[0], /the arrow deals no damage/);
    }
    const pin = creature("Sprinkle Pixie Dust | Pin Tingwheely").plan;
    assert.deepEqual(rows(way(pin, "Befuddlement")).failure, ["stupefied 1 1 minutes turn-start/effect-start"]);
    assert.deepEqual(rows(way(pin, "Befuddlement")).criticalFailure, ["stupefied 2 1 minutes turn-start/effect-start"]);
    assert.match(said(way(pin, "Memory Loss")), /loses the last 5 minutes of its memory/);
    const pixie = creature("Sprinkle Pixie Dust | Pixie (PFS 2-00)").plan;
    assert.deepEqual([way(pixie, "Subdual").resolution.check.basic, way(pixie, "Subdual").resolution.sharedDamage.components.map((each) => each.formula)], [true, ["4d6[mental]"]]);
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
        for (const mode of plan.modes) assert.deepEqual([mode.plan.resolution.check.against.value, mode.plan.resolution.attackAdjustment], [16, { question: "Was the arrow a critical hit?", choices: [{ value: 0, label: "No" }, { value: -2, label: "Yes: –2 to the save" }] }]);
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

test("Eye Ray: cold, electricity or fire on the eye ray Strike's hit (doubled on a critical hit), or Petrify at rank 6, DC 26; not last round's option; after all four, 1d4 rounds", async () => {
    users[0].isSelf = true;
    try {
        for (const key of ["Eye Ray | Retriever", "Eye Ray | Runt Retriever"]) {
            const c = creature(key);
            const { plan } = c;
            assert.deepEqual(plan.modes.map((mode) => [mode.name, mode.plan.builtin, mode.plan.builtin === "strike-activity" ? mode.plan.onHit.damage[0] : `${mode.plan.spell.name} ${mode.plan.rank} ${mode.plan.dc}`]),
                [["Cold", "strike-activity", "(2d12+13)[cold]"], ["Electricity", "strike-activity", "(2d12+13)[electricity]"], ["Fire", "strike-activity", "(2d12+13)[fire]"], ["Petrification", "cast-spell", "Petrify 6 26"]]);
            assert.deepEqual(plan.history, { noRepeat: "round", cycle: { count: 4, recharge: "1d4" } });
        }
        const c = creature("Eye Ray | Retriever");
        const ray = c.weapon("Eye Ray", true);
        const [a] = foes("RayFoe");
        game.combat = { id: "ray", started: true, round: 1, combatants: [] };
        const pick = async (index) => { fresh(); await live.playAbility(c.item, c.plan, c.t, [a]); const picker = message(posted.find((data) => data.flags?.[ID]?.card?.kind === "modes")); await live.asGM(picker, "mode", null, { mode: index }); return picker; };
        await pick(0);
        await attack(c.t, a, ray, "criticalSuccess");
        assert.deepEqual(cards().filter((card) => card.kind === "resolve").map((card) => card.plan.resolution.outcomes.criticalSuccess.damage.formulas.map((each) => each.formula)), [["2*(2d12+13)[cold]"]]);
        game.combat.round = 2;
        await assert.rejects(pick(0), /used Cold last round/);
        await pick(2);
        game.combat.round = 3;
        await pick(0);
        await pick(1);
        assert.equal(posted.some((data) => /can't|recharg/i.test(data.content ?? "")), false, "three of four: nothing yet");
        await pick(3);
        assert.deepEqual(c.item.flags[ID].modeHistory.used, []);
        assert.equal(c.t.actor.itemTypes.effect.length, 1, "the 1d4 rounds started");
    } finally { users[0].isSelf = undefined; game.combat = null; }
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
    for (const [outcome, success, critical, failure] of [["criticalSuccess", ["6d6[void]"], ["2*(6d6)[void]", "4d6[persistent,void]"], ["3d4+18[piercing]"]], ["failure", ["6d6[void]"], ["2*(6d6)[void]", "4d6[persistent,void]"], ["3d4+18[piercing]"]]]) {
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
