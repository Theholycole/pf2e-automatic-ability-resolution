// (Follow-up audit A3, 2026-12-20) Strike activities read from their pack text (test/fixtures/strike-exceptions.json): Avalanche Pummel and Cruel Shot's
// damage on an ordinary miss and none on a critical one; Hit 'Em Hard's two-attack count, its toggle, the save on a critical hit only; For Nirmathas!'s two
// Strikes at one creature with its −2 toggle, the save when both hit; Thunderous Tail's different creatures, DC by degree; Bloody Assault's bleed only
// once both Strikes hit and PF2e applied damage to each.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const ID = "pf2e-automatic-ability-resolution";
const FIX = JSON.parse(fs.readFileSync(new URL("./fixtures/strike-exceptions.json", import.meta.url)));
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
users[0].isSelf = true;
const live = await import("../scripts/live.js");
const { compileAbility } = await import("../src/compiler/index.js");
const cards = () => posted.filter((data) => data.flags?.[ID]?.card).map((data) => data.flags[ID].card);

function creature(name) {
    const fix = FIX[name];
    const t = tokenOf(fix.creature.replace(/\W+/g, ""), 0);
    t.actor.rollOptions = { all: {}, damage: {} };
    t.actor.toggles = [];
    t.actor.toggleRollOption = async (domain, option, itemId, value) => { t.actor.toggles.push([domain, option, value]); (t.actor.rollOptions[domain] ??= {})[option] = value; };
    t.actor.items = fix.strikes.map((strike) => ({ type: "melee", name: strike.name, system: { traits: { value: strike.traits }, damageRolls: { a: strike.damage } } }));
    const item = { type: "action", id: name.replace(/\W+/g, ""), name, uuid: null, actor: t.actor, flags: {}, async setFlag(scope, key, value) { (this.flags[scope] ??= {})[key] = value; }, async unsetFlag(scope, key) { delete this.flags[scope]?.[key]; }, system: { slug: null, actionType: { value: "action" }, actions: { value: fix.actions }, traits: { value: [] }, rules: fix.rules, description: { value: fix.description } } };
    const plan = compileAbility(item, { actor: t.actor, pack: fix.pack });
    scene.tokens = [t];
    return { t, item, plan, weapon: (strikeName, ranged = false) => { const weapon = { name: strikeName, type: "melee", uuid: `Item.${t.id}-${strikeName.replace(/\W+/g, "")}`, actor: t.actor, isRanged: ranged, system: { traits: { value: [] } } }; items.set(weapon.uuid, weapon); return weapon; } };
}
const foes = (...names) => { const list = names.map((name, index) => tokenOf(name, 100 * (index + 1))); scene.tokens.push(...list); return list; };
const attack = (src, target, weapon, outcome) => live.cardsForRiders({ token: src, actor: src.actor, flags: { pf2e: { origin: { uuid: weapon.uuid }, context: { type: "attack-roll", target: { token: target?.uuid ?? null }, outcome, options: [] } } } });
const fresh = () => { posted.length = 0; warns.length = 0; };

test("the six compile from their pack text", () => {
    const avalanche = creature("Avalanche Pummel").plan;
    assert.deepEqual([avalanche.strike, avalanche.onHit.conditions.map((c) => [c.slug, c.duration.expiry, c.duration.anchor]), avalanche.onHit.critical.map((c) => c.slug), avalanche.onHit.missDamage], ["icicle gouge", [["dazzled", "turn-start", "source-turn"]], ["blinded"], ["13[piercing]"]]);
    const cruel = creature("Cruel Shot").plan;
    assert.deepEqual([cruel.strike, cruel.strikeRanged, cruel.onHit.damage, cruel.onHit.missDamage, cruel.nativeToggle.option], ["shortbow", true, [], ["2d6[untyped]"], "cruel-shot"]);
    const hard = creature("Hit 'Em Hard").plan;
    // (Recheck 105: its sheet's die sits on every Strike's damage — never switched. Recheck 107: the die goes in the Strike's own damage roll, by
    // the GM — rolled apart, resistances would count twice.)
    assert.deepEqual([hard.strike, hard.countsAs, hard.onHit.damage, hard.onHit.saveOn, hard.onHit.save.resolution.check.against.value, hard.nativeToggle], ["club", 2, [], "criticalSuccess", 18, undefined]);
    assert.match(hard.notes[0], /^Add 1d6 to this Strike's damage roll \(in its damage dialog\), so it's part of the Strike's damage and resistances count once\. Its sheet's Hit 'Em Hard switch adds it too, but to every Strike while it's on\.$/);
    const nir = creature("For Nirmathas!").plan;
    assert.deepEqual([nir.strike, nir.series.count, nir.series.target, nir.series.bothHit.resolution.check.against.value, nir.nativeToggle], ["battle axe", 2, "same", 26, undefined]);
    assert.match(nir.notes[0], /each takes a −2 penalty — add it to both rolls/);
    const tail = creature("Thunderous Tail").plan;
    assert.deepEqual([tail.strike, tail.series.count, tail.series.target, tail.series.perHit.success.resolution.check.against.value, tail.series.perHit.criticalSuccess.resolution.check.against.value, tail.series.perHit.success.resolution.check.traits], ["tail", 3, "different", 25, 30, ["animal"]]);
    const bloody = creature("Bloody Assault").plan;
    assert.deepEqual([bloody.strike, bloody.series.count, bloody.series.target, bloody.series.bothDamaged.resolution.outcomes.success.damage.formulas[0].formula], [null, 2, "different", "2d6[persistent,bleed]"]);
});

test("Avalanche Pummel and Cruel Shot: an ordinary miss still deals damage, a critical miss none; Cruel Shot's hit adds no card of its own", async () => {
    for (const [name, strike, ranged, amount] of [["Avalanche Pummel", "Icicle Gouge", false, "13[piercing]"], ["Cruel Shot", "Shortbow", true, "2d6[untyped]"]]) {
        for (const [outcome, expected] of [["failure", [amount]], ["criticalFailure", null]]) {
            fresh();
            const c = creature(name);
            const [foe] = foes(`Foe-${name}-${outcome}`);
            await live.playAbility(c.item, c.plan, c.t, [foe]);
            await attack(c.t, foe, c.weapon(strike, ranged), outcome);
            const card = cards()[0];
            assert.deepEqual(card ? card.plan.resolution.outcomes.failure.damage.formulas.map((f) => f.formula) : null, expected, `${name} ${outcome}`);
        }
    }
    fresh();
    const c = creature("Avalanche Pummel");
    const [foe] = foes("Dazzle");
    await live.playAbility(c.item, c.plan, c.t, [foe]);
    await attack(c.t, foe, c.weapon("Icicle Gouge"), "criticalSuccess");
    assert.deepEqual(cards()[0].plan.resolution.outcomes.criticalSuccess.effects.map((e) => e.slug), ["blinded"]);
    fresh();
    const cruel = creature("Cruel Shot");
    const [mark] = foes("Mark");
    await live.playAbility(cruel.item, cruel.plan, cruel.t, [mark]);
    assert.deepEqual(cruel.t.actor.toggles, [["all", "cruel-shot", true]]);
    await attack(cruel.t, mark, cruel.weapon("Shortbow", true), "success");
    assert.equal(cards().length, 0, "its sheet's own dice; no card");
});

test("Hit 'Em Hard: no card on a hit (its die is in the Strike's roll), the save card on a critical hit only; its thrown club isn't it", async () => {
    for (const [outcome, count] of [["success", 0], ["criticalSuccess", 1]]) {
        fresh();
        const c = creature("Hit 'Em Hard");
        const [foe] = foes(`Club-${outcome}`);
        await live.playAbility(c.item, c.plan, c.t, [foe]);
        await attack(c.t, foe, c.weapon("Club"), outcome);
        assert.equal(cards().length, count, outcome);
        assert.deepEqual(c.t.actor.toggles, [], "its sheet's toggle never switched");
    }
    fresh();
    const c = creature("Hit 'Em Hard");
    const [foe] = foes("Thrown");
    const thrown = c.weapon("Club", true);
    await live.playAbility(c.item, c.plan, c.t, [foe]);
    await attack(c.t, foe, thrown, "criticalSuccess");
    assert.equal(cards().length, 0);
});

test("For Nirmathas!: both hits on one creature, the save; one miss, none; a Strike at another creature not counted", async () => {
    fresh();
    let c = creature("For Nirmathas!");
    const [a, b] = foes("NA", "NB");
    const axe = c.weapon("Battle Axe");
    await live.playAbility(c.item, c.plan, c.t, [a]);
    await attack(c.t, a, axe, "success");
    await attack(c.t, b, axe, "success");
    assert.match(warns.at(-1), /all against NA/);
    await attack(c.t, a, axe, "criticalSuccess");
    assert.deepEqual(c.t.actor.toggles, [], "its sheet's −2 is the GM's");
    assert.deepEqual(cards().map((card) => [card.targets.map((t) => t.name), card.plan.resolution.check.against.value]), [[["NA"], 26]]);
    fresh();
    c = creature("For Nirmathas!");
    const [m] = foes("NM");
    await live.playAbility(c.item, c.plan, c.t, [m]);
    await attack(c.t, m, c.weapon("Battle Axe"), "success");
    await attack(c.t, m, c.weapon("Battle Axe"), "failure");
    assert.equal(cards().length, 0);
});

test("Thunderous Tail: a save per hit, DC 25 or 30 by the degree; a creature already struck not counted; at most three", async () => {
    fresh();
    const c = creature("Thunderous Tail");
    const [a, b, d, e] = foes("TA", "TB", "TD", "TE");
    const tail = c.weapon("Tail");
    await live.playAbility(c.item, c.plan, c.t, []);
    await attack(c.t, a, tail, "success");
    await attack(c.t, a, tail, "success");
    assert.match(warns.at(-1), /already struck/);
    await attack(c.t, b, tail, "criticalSuccess");
    await attack(c.t, d, tail, "failure");
    await attack(c.t, e, tail, "success");
    assert.deepEqual(cards().map((card) => [card.targets[0].name, card.plan.resolution.check.against.value]), [["TA", 25], ["TB", 30]]);
});

test("Bloody Assault: bleed on both once both hit and PF2e applied damage from those Strikes; fully resisted on one, none; a miss, none", async () => {
    const taken = (victim, weapon, lost = 5) => live.seriesAfterDamage({ token: victim, flags: { pf2e: { context: { type: "damage-taken" }, origin: { uuid: weapon.uuid }, appliedDamage: { uuid: victim.actor.uuid, isHealing: false, updates: lost ? [{ path: "system.attributes.hp.value", value: lost }] : [] } } } });
    for (const mode of ["both", "resisted", "miss", "other-source"]) {
        fresh();
        const c = creature("Bloody Assault");
        const [a, b] = foes(`BA-${mode}`, `BB-${mode}`);
        c.t.disposition = -1; a.disposition = b.disposition = 1;
        const axe = c.weapon("Orc Necksplitter");
        await live.playAbility(c.item, c.plan, c.t, []);
        await attack(c.t, a, axe, "success");
        await taken(a, axe);
        await attack(c.t, b, axe, mode === "miss" ? "failure" : "success");
        if (mode === "both") await taken(b, axe);
        if (mode === "resisted") await taken(b, axe, 0);
        if (mode === "other-source") await taken(b, { uuid: "Item.someone-else" });
        const expected = mode === "both" ? [[`BA-${mode}`, `BB-${mode}`]] : [];
        assert.deepEqual(cards().map((card) => card.targets.map((t) => t.name)), expected, mode);
    }
});

// (Recheck 105) Hidden creatures' degree cards whispered and locked; Bloody Assault's damage needs its Strike's weapon, the creature and its token,
// before the next attack — no spells, no allies; a creature swapped out of its token refused; Thunderous Tail ended by another ability.
test("recheck 105: privacy and lock; Bloody Assault evidence; replacement actor; Tail stopped early", async () => {
    fresh();
    let c = creature("Avalanche Pummel");
    const [secret] = foes("Secret5");
    secret.hidden = true;
    await live.playAbility(c.item, c.plan, c.t, [secret]);
    const sent = [];
    const create = ChatMessage.create;
    ChatMessage.create = async (data) => { sent.push(data); const m = { id: `s${sent.length}`, ...data, getFlag(id, key) { return this.flags[id][key]; }, async update() { return this; } }; posted.push(m); return m; };
    try { await attack(c.t, secret, c.weapon("Icicle Gouge"), "failure"); } finally { ChatMessage.create = create; }
    const card = sent.find((data) => data.flags?.[ID]?.card);
    assert.deepEqual(card.whisper, ["gm"]);
    assert.equal(card.flags[ID].card.plan.lockTargets, true);
    await assert.rejects(live.asGM(posted.find((m) => m.id?.startsWith("s") && m.flags?.[ID]?.card), "targets", null, { targetUuids: ["Token.Free"] }), /fixed/);

    const taken = (victim, weapon, { speaker = victim, lost = 5 } = {}) => live.seriesAfterDamage({ speaker: { scene: "t", token: speaker.id }, flags: { pf2e: { context: { type: "damage-taken" }, origin: weapon ? { uuid: weapon.uuid } : null, appliedDamage: { uuid: victim.actor.uuid, isHealing: false, updates: lost ? [{ path: "system.attributes.hp.value", value: lost }] : [] } } } });
    for (const mode of ["noOrigin", "resistedThenLater", "spell", "swap", "linked", "ally", "control"]) {
        fresh();
        c = creature("Bloody Assault");
        c.t.disposition = -1;
        const [a, b] = foes(`BA5-${mode}`, `BB5-${mode}`);
        for (const each of [a, b]) { each.uuid = `Scene.t.Token.${each.id}`; each.disposition = 1; }
        if (mode === "ally") b.disposition = -1;
        const axe = c.weapon("Orc Necksplitter");
        const spell = { name: "Ray", type: "spell", uuid: `Item.ray-${mode}`, actor: c.t.actor, system: { traits: { value: [] } } };
        items.set(spell.uuid, spell);
        const weapon = mode === "spell" ? spell : axe;
        await live.playAbility(c.item, c.plan, c.t, []);
        await attack(c.t, a, weapon, "success");
        if (mode === "resistedThenLater") await taken(a, axe, { lost: 0 });
        else await taken(a, mode === "noOrigin" ? null : axe);
        await attack(c.t, b, weapon, "success");
        if (mode === "swap") b.actor = tokenOf("Replacement5").actor;
        const twin = tokenOf(`Twin5-${mode}`);
        await taken(b, axe, { speaker: mode === "linked" ? twin : b });
        if (mode === "resistedThenLater") { await attack(c.t, a, axe, "success"); await taken(a, axe); }
        assert.equal(cards().length, mode === "control" ? 1 : 0, mode);
    }

    fresh();
    c = creature("For Nirmathas!");
    const [n] = foes("N5");
    await live.playAbility(c.item, c.plan, c.t, [n]);
    await attack(c.t, n, c.weapon("Battle Axe"), "success");
    const original = n.actor;
    n.actor = tokenOf("Replacement6").actor;
    await attack(c.t, n, c.weapon("Battle Axe"), "success");
    n.actor = original;
    assert.equal(cards().length, 0);
    assert.match(warns.at(-1), /all against N5/);

    fresh();
    c = creature("Thunderous Tail");
    const [x, y] = foes("TX5", "TY5");
    await live.playAbility(c.item, c.plan, c.t, []);
    await attack(c.t, x, c.weapon("Tail"), "success");
    await live.playAbility({ ...c.item, name: "Something Else" }, { builtin: "roll-option", option: "x", label: "x" }, c.t, []);
    await attack(c.t, y, c.weapon("Tail"), "success");
    assert.deepEqual(cards().map((card) => card.targets[0].name), ["TX5"], "the later tail Strike isn't part of it");
});

// (Recheck 105, found live) A Strike activity's card: its miss rows carry only a miss's own damage, never the hit's die.
test("Hit 'Em Hard's card: the 1d6 on its hit rows only", async () => {
    fresh();
    const c = creature("Hit 'Em Hard");
    const [foe] = foes("Rows");
    // (A Strike activity whose own die is rolled apart.)
    await live.playAbility(c.item, { ...c.plan, onHit: { ...c.plan.onHit, damage: ["1d6[strike]"] } }, c.t, [foe]);
    await attack(c.t, foe, c.weapon("Club"), "success");
    const rows = cards()[0].plan.resolution.outcomes;
    assert.deepEqual(Object.fromEntries(Object.entries(rows).map(([degree, row]) => [degree, row.damage.formulas?.map((f) => f.formula) ?? []])), { criticalSuccess: ["2*(1d6)[untyped]"], success: ["1d6[untyped]"], failure: [], criticalFailure: [] });
});

// (Recheck 106) Bloody Assault: windows closed before anything is refused; the GM's one question when a Strike's damage can't be told; PF2e's
// enemies (alliance first); one creature in two tokens is one creature. Hit 'Em Hard bound to its token and turn; a sheet switch already on — no
// module die, For Nirmathas!'s −2 not added twice. Thunderous Tail ended by a spell attack or the GM's End button.
test("recheck 106: Bloody Assault windows, GM question, enemies; bound Hit 'Em Hard; preset switches; Tail ends", async () => {
    const asked = [];
    let answer = true;
    globalThis.foundry = { ...(globalThis.foundry ?? {}), applications: { api: { DialogV2: { async confirm({ content }) { assert.ok(this?.confirm, "called on DialogV2"); asked.push(content); return answer; } } } } };
    const bloody = async (mode) => {
        fresh(); asked.length = 0;
        const c = creature("Bloody Assault"); c.t.actor.uuid += mode;
        const [a, b] = foes(`A${mode}`, `B${mode}`);
        const w = c.weapon("Orc Necksplitter");
        for (const t of [a, b, c.t]) { t.disposition = t === c.t ? -1 : 1; t.actor.alliance = t === c.t ? "opposition" : "party"; t.actor.isEnemyOf = (o) => o.alliance != null && o.alliance !== t.actor.alliance; }
        if (mode === "neutral") { a.actor.alliance = null; a.disposition = 0; }
        if (mode === "sameDisp") a.disposition = -1;
        if (mode === "linked") b.actor = a.actor;
        if (mode === "unknown") { delete a.actor.alliance; delete c.t.actor.alliance; a.disposition = 0; }
        await live.playAbility(c.item, c.plan, c.t, []);
        const taken = (v, lost = 5, speaker = true) => live.seriesAfterDamage({ token: speaker ? v : null, flags: { pf2e: { context: { type: "damage-taken" }, origin: { uuid: w.uuid }, appliedDamage: { uuid: v.actor.uuid, isHealing: false, updates: lost ? [{ path: "system.attributes.hp.value", value: lost }] : [] } } } });
        await attack(c.t, a, w, "success");
        if (mode === "resistRepeat") { await taken(a, 0); await attack(c.t, a, w, "success"); }
        if (!["bothFirst", "bothFirstNo", "noSpeaker"].includes(mode)) await taken(a);
        if (mode === "noSpeaker") await taken(a, 5, false);
        await attack(c.t, b, w, "success");
        if (mode.startsWith("bothFirst")) await taken(a);
        await taken(b);
        return { cards: cards().map((card) => card.targets.map((t) => t.name)), asked: asked.length, warns: [...warns] };
    };
    assert.deepEqual((await bloody("normal")).cards, [["Anormal", "Bnormal"]]);
    assert.deepEqual((await bloody("normal")).asked, 0);
    const resist = await bloody("resistRepeat");
    assert.deepEqual([resist.cards, resist.asked], [[], 0]);
    answer = true;
    const both = await bloody("bothFirst");
    assert.deepEqual([both.cards, both.asked], [[["AbothFirst", "BbothFirst"]], 1]);
    assert.match(asked[0], /Did both of these Strikes .* at AbothFirst and BbothFirst — deal damage after resistances/);
    answer = false;
    assert.deepEqual(await bloody("bothFirstNo"), { cards: [], asked: 1, warns: [] });
    answer = true;
    assert.deepEqual((await bloody("noSpeaker")).asked, 1);
    assert.deepEqual((await bloody("neutral")).cards, []);
    assert.deepEqual((await bloody("sameDisp")).cards, [["AsameDisp", "BsameDisp"]]);
    const linked = await bloody("linked");
    assert.deepEqual(linked.cards, []);
    assert.match(linked.warns[0], /already struck/);
    const unknown = await bloody("unknown");
    assert.ok(asked.some((q) => /Is Aunknown an opponent/.test(q)));
    assert.deepEqual(unknown.cards, [["Aunknown", "Bunknown"]]);

    const hard = async (mode) => {
        fresh();
        const c = creature(mode === "nirmathas" ? "For Nirmathas!" : "Hit 'Em Hard"); c.t.actor.uuid += mode;
        const [a, twin] = foes(`H${mode}`, `Twin${mode}`); twin.actor = c.t.actor;
        game.combat = { id: mode, started: true, round: 1, turn: 0, combatant: { token: c.t, tokenId: c.t.id } };
        game.combat.combatants = [game.combat.combatant]; game.combats = [game.combat];
        if (mode === "preset") c.t.actor.rollOptions.all["hit-em-hard"] = true;
        if (mode === "nirmathas") c.t.actor.rollOptions.all["for-nirmathas"] = true;
        const w = c.weapon(mode === "nirmathas" ? "Battle Axe" : "Club"); w.system.damageRolls = { x: { damageType: "bludgeoning" } };
        await live.playAbility(c.item, c.plan, c.t, []);
        if (mode === "later") { game.combat.round++; await live.togglesAtTurn(game.combat); }
        await attack(mode === "twin" ? twin : c.t, a, w, mode === "nirmathas" ? "success" : "criticalSuccess");
        const out = { cards: cards().map((card) => card.plan.resolution.kind), notes: posted.map((m) => m.content ?? "").join(" "), toggles: c.t.actor.toggles.length };
        game.combat = null; game.combats = null;
        return out;
    };
    assert.deepEqual((await hard("normal")).cards, ["save"]);
    for (const mode of ["twin", "later"]) assert.deepEqual((await hard(mode)).cards, [], mode);
    const preset = await hard("preset");
    assert.deepEqual([preset.cards, preset.toggles], [["save"], 0]);
    assert.doesNotMatch(preset.notes, /Add 1d6 to this Strike's damage roll/);
    assert.match(preset.notes, /switch is already on, so the extra damage comes from the sheet/);
    const nir = await hard("nirmathas");
    assert.match(nir.notes, /already take the −2 — don't add it again/);
    assert.doesNotMatch(nir.notes, /add it to both rolls/);

    const tail = async (mode) => {
        fresh();
        const c = creature("Thunderous Tail"); c.t.actor.uuid += mode;
        const [a, b] = foes(`T${mode}`, `U${mode}`);
        const w = c.weapon("Tail");
        await live.playAbility(c.item, c.plan, c.t, []);
        const end = posted.find((m) => m.flags?.[ID]?.seriesEnd);
        await attack(c.t, a, w, "success");
        if (mode === "spell") { const spell = c.weapon("Ray"); spell.type = "spell"; await attack(c.t, b, spell, "success"); }
        if (mode === "end") assert.equal(await live.endSeries(end.flags[ID].seriesEnd.actorUuid, end.flags[ID].seriesEnd.at), true);
        await attack(c.t, b, w, "success");
        return { saves: cards().length, end: Boolean(end) };
    };
    assert.deepEqual(await tail("plain"), { saves: 2, end: true });
    assert.deepEqual(await tail("spell"), { saves: 1, end: true });
    assert.deepEqual(await tail("end"), { saves: 1, end: true });
    delete globalThis.foundry.applications;
});

// (Recheck 107) Bloody Assault's watch: only within its use's encounter turn and 10 minutes — an earlier turn, an ended encounter, the time
// passed, or a turn change while the GM answers: no question or no card. Damage with no token to tell it by closes its window, never proof — the
// GM's question; a No is final.
test("recheck 107: Bloody Assault's watch expires; unidentified damage asks the GM", async () => {
    const results = {};
    for (const mode of ["normal", "delayed", "no", "firstMissing", "secondMissing", "bothMissing", "bothMissingNo", "resisted", "later", "end", "during", "timeout", "dropped"]) {
        fresh();
        const c = creature("Bloody Assault"); c.t.actor.uuid += `r107${mode}`;
        const [a, b, other] = foes(`F7${mode}`, `S7${mode}`, `C7${mode}`);
        const w = c.weapon("Orc Necksplitter");
        for (const t of [a, b, other, c.t]) { t.disposition = t === c.t ? -1 : 1; t.actor.alliance = t === c.t ? "opposition" : "party"; t.actor.isEnemyOf = (o) => o.alliance != null && o.alliance !== t.actor.alliance; }
        const combat = (game.combat = { id: `r107${mode}`, started: true, round: 1, turn: 0, combatant: { token: c.t, tokenId: c.t.id } });
        combat.combatants = [combat.combatant]; game.combats = [combat];
        let asked = 0;
        const real = Date.now;
        globalThis.foundry = { ...(globalThis.foundry ?? {}), applications: { api: { DialogV2: { async confirm() { asked++; if (mode === "during") { combat.round++; await live.togglesAtTurn(combat); } return !/no$/i.test(mode); } } } } };
        await live.playAbility(c.item, c.plan, c.t, []);
        const taken = (v, missing = false, lost = 5) => live.seriesAfterDamage({ token: missing ? null : v, flags: { pf2e: { context: { type: "damage-taken" }, origin: { uuid: w.uuid }, appliedDamage: { uuid: v.actor.uuid, isHealing: false, updates: lost ? [{ path: "system.attributes.hp.value", value: lost }] : [] } } } });
        const delayed = ["delayed", "no", "during"].includes(mode);
        const late = ["later", "timeout", "end", "dropped"].includes(mode);
        await attack(c.t, a, w, "success");
        if (!delayed) await taken(a, ["firstMissing", "bothMissing", "bothMissingNo"].includes(mode), mode === "resisted" ? 0 : 5);
        await attack(c.t, b, w, "success");
        if (delayed) await taken(a);
        if (!late) await taken(b, ["secondMissing", "bothMissing", "bothMissingNo"].includes(mode));
        if (["later", "end"].includes(mode)) { combat.round++; if (mode === "end") combat.started = false; await live.togglesAtTurn(combat, mode === "end"); }
        if (mode === "dropped") { combat.combatants = []; await live.dropCombatant({ ...combat.combatant, parent: combat }); }
        if (mode === "timeout") Date.now = () => real() + 601000;
        if (late) await attack(c.t, other, w, "success");
        if (mode === "bothMissingNo") await taken(b);
        Date.now = real;
        results[mode] = [asked, cards().length];
    }
    assert.deepEqual(results, {
        normal: [0, 1], delayed: [1, 1], no: [1, 0], firstMissing: [1, 1], secondMissing: [1, 1], bothMissing: [1, 1], bothMissingNo: [1, 0],
        resisted: [0, 0], later: [0, 0], end: [0, 0], during: [1, 0], timeout: [0, 0], dropped: [0, 0]
    });
    game.combat = null; game.combats = null;
    delete globalThis.foundry.applications;
});

// (Recheck 108) A GM question still open while the creature is removed and added back, or its turn advanced and rewound: no card. A use out of an
// encounter: no card once its creature's encounter starts; still one out of any encounter, or when only another creature's encounter starts.
test("recheck 108: Bloody Assault's open question retired by encounter changes; an outside use ends when its encounter starts", async () => {
    const results = {};
    for (const mode of ["same", "readded", "rewound", "different", "outside", "started", "otherCombat"]) {
        fresh();
        const c = creature("Bloody Assault"); c.t.actor.uuid += `r108${mode}`;
        const [a, b, other] = foes(`F8${mode}`, `S8${mode}`, `C8${mode}`);
        const w = c.weapon("Orc Necksplitter");
        for (const t of [a, b, other, c.t]) { t.disposition = t === c.t ? -1 : 1; t.actor.alliance = t === c.t ? "opposition" : "party"; t.actor.isEnemyOf = (o) => o.alliance != null && o.alliance !== t.actor.alliance; }
        const outside = ["outside", "started", "otherCombat"].includes(mode);
        const combat = (game.combat = { id: `r108${mode}`, started: !outside, round: 1, turn: 0, combatant: { token: c.t, tokenId: c.t.id } });
        combat.combatants = [combat.combatant]; game.combats = [combat];
        let asked = 0;
        globalThis.foundry = { ...(globalThis.foundry ?? {}), applications: { api: { DialogV2: { async confirm() {
            asked++;
            if (mode === "readded") { const old = combat.combatant; combat.combatants = []; combat.combatant = null; await live.dropCombatant({ ...old, parent: combat }); combat.combatants = [(combat.combatant = { ...old, id: "new" })]; }
            if (mode === "rewound") { combat.turn++; await live.togglesAtTurn(combat); combat.turn--; await live.togglesAtTurn(combat); }
            if (mode === "different") await live.togglesAtTurn({ ...combat, id: "other" }, true);
            return true;
        } } } } };
        await live.playAbility(c.item, c.plan, c.t, []);
        const taken = (v) => live.seriesAfterDamage({ token: v, flags: { pf2e: { context: { type: "damage-taken" }, origin: { uuid: w.uuid }, appliedDamage: { uuid: v.actor.uuid, isHealing: false, updates: [{ path: "system.attributes.hp.value", value: 5 }] } } } });
        await attack(c.t, a, w, "success");
        if (outside) await taken(a);
        await attack(c.t, b, w, "success");
        if (mode === "started") combat.started = true;
        if (mode === "otherCombat") { combat.combatants = [{ token: other, tokenId: other.id }]; combat.combatant = combat.combatants[0]; combat.started = true; }
        if (!outside) await taken(a);
        await taken(b);
        results[mode] = [asked, cards().length];
    }
    assert.deepEqual(results, { same: [1, 1], readded: [1, 0], rewound: [1, 0], different: [1, 1], outside: [0, 1], started: [0, 0], otherCombat: [0, 1] });
    game.combat = null; game.combats = null;
    delete globalThis.foundry.applications;
});

// (Recheck 109) A use from outside any encounter: its creature's encounter starting and ending before the last damage — no card, automatic or
// by the GM's Yes; joining a running encounter too. Another creature's encounter leaves it alone.
test("recheck 109: an outside use retired for good when its creature enters an encounter", async () => {
    const results = {};
    for (const mode of ["outside", "cycle", "cycleAsk", "joined", "unrelated"]) {
        fresh();
        const c = creature("Bloody Assault"); c.t.actor.uuid += `r109${mode}`;
        const [a, b, other] = foes(`F9${mode}`, `S9${mode}`, `C9${mode}`);
        const w = c.weapon("Orc Necksplitter");
        for (const t of [a, b, other, c.t]) { t.disposition = t === c.t ? -1 : 1; t.actor.alliance = t === c.t ? "opposition" : "party"; t.actor.isEnemyOf = (o) => o.alliance != null && o.alliance !== t.actor.alliance; }
        const mine = { token: c.t, tokenId: c.t.id };
        const combat = (game.combat = { id: `r109${mode}`, started: false, round: 1, turn: 0, combatant: mine });
        combat.combatants = mode === "unrelated" ? [(combat.combatant = { token: other, tokenId: other.id })] : [mine]; game.combats = [combat];
        let answer, asked = 0;
        globalThis.foundry = { ...(globalThis.foundry ?? {}), applications: { api: { DialogV2: { async confirm() { asked++; return new Promise((resolve) => { answer = resolve; }); } } } } };
        const taken = (v) => live.seriesAfterDamage({ token: v, flags: { pf2e: { context: { type: "damage-taken" }, origin: { uuid: w.uuid }, appliedDamage: { uuid: v.actor.uuid, isHealing: false, updates: [{ path: "system.attributes.hp.value", value: 5 }] } } } });
        await live.playAbility(c.item, c.plan, c.t, []);
        await attack(c.t, a, w, "success");
        if (mode !== "cycleAsk") await taken(a);
        await attack(c.t, b, w, "success");
        let wait = null;
        if (mode === "cycleAsk") { await taken(a); wait = taken(b); }
        if (mode === "joined") { combat.combatants = []; combat.started = true; combat.combatants = [mine]; await live.retireOutsideWatches(combat); combat.started = false; }
        else if (mode !== "outside") { combat.started = true; await live.togglesAtTurn(combat); combat.started = false; await live.togglesAtTurn(combat, true); }
        if (wait) { answer(true); await wait; } else await taken(b);
        results[mode] = [asked, cards().length];
    }
    assert.deepEqual(results, { outside: [0, 1], cycle: [0, 0], cycleAsk: [1, 0], joined: [0, 0], unrelated: [0, 1] });
    game.combat = null; game.combats = null;
    delete globalThis.foundry.applications;
});

// (Recheck 110) Its creature entering an encounter retires the outside use itself, not only its damage watch — between the hits, or before either;
// a new use after the encounter counts. An encounter on another scene, with the same token id, leaves it alone.
test("recheck 110: an outside use's pending series retired on entry; another scene's same token id doesn't", async () => {
    const results = {};
    for (const mode of ["between", "before", "newUse", "otherScene"]) {
        fresh();
        const c = creature("Bloody Assault"); c.t.actor.uuid += `r110${mode}`;
        const [a, b] = foes(`F10${mode}`, `S10${mode}`);
        const w = c.weapon("Orc Necksplitter");
        for (const t of [a, b, c.t]) { t.disposition = t === c.t ? -1 : 1; t.actor.alliance = t === c.t ? "opposition" : "party"; t.actor.isEnemyOf = (o) => o.alliance != null && o.alliance !== t.actor.alliance; }
        c.t.parent = { id: "t" };
        const member = mode === "otherScene" ? { tokenId: c.t.id, sceneId: "clone" } : { token: c.t, tokenId: c.t.id, sceneId: "t" };
        const combat = (game.combat = { id: `r110${mode}`, started: false, round: 1, turn: 0, combatant: member, combatants: [member] });
        game.combats = [combat];
        const taken = (v) => live.seriesAfterDamage({ token: v, flags: { pf2e: { context: { type: "damage-taken" }, origin: { uuid: w.uuid }, appliedDamage: { uuid: v.actor.uuid, isHealing: false, updates: [{ path: "system.attributes.hp.value", value: 5 }] } } } });
        const cycle = async () => { combat.started = true; await live.togglesAtTurn(combat); combat.started = false; await live.togglesAtTurn(combat, true); };
        await live.playAbility(c.item, c.plan, c.t, []);
        if (["before", "newUse"].includes(mode)) await cycle();
        if (mode === "newUse") await live.playAbility(c.item, c.plan, c.t, []);
        await attack(c.t, a, w, "success"); await taken(a);
        if (["between", "otherScene"].includes(mode)) await cycle();
        await attack(c.t, b, w, "success"); await taken(b);
        results[mode] = cards().length;
        delete c.t.parent;
    }
    assert.deepEqual(results, { between: 0, before: 0, newUse: 1, otherScene: 1 });
    game.combat = null; game.combats = null;
});
