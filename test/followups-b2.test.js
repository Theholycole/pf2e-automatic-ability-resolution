// (Follow-up audit B2, 2026-12-20) Blade Barrage ×3, Bloody Rebel, Visceral Reap and Undead, Attack! read from their pack text
// (test/fixtures/paired-strikes-b2.json).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const ID = "pf2e-automatic-ability-resolution";
const FIX = JSON.parse(fs.readFileSync(new URL("./fixtures/paired-strikes-b2.json", import.meta.url)));
const posted = [];
const warns = [];
const users = [{ id: "gm", isGM: true }];
const scene = { uuid: "Scene.t", id: "t", grid: { size: 100, distance: 5 }, tokens: [] };
const tokenOf = (name, x = 100, ac = 25) => { const actor = { uuid: `Actor.${name}`, name, type: "npc", traits: new Set(), system: { attributes: { hp: { value: 30, max: 30 }, ac: { value: ac } } }, itemTypes: { action: [], condition: [], effect: [] }, conditions: { active: [] }, isOfType: (kind) => kind === "creature" }; return { id: name, uuid: `Token.${name}`, name, parent: scene, disposition: -1, x, y: 0, width: 1, height: 1, elevation: 0, actor, object: null }; };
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

let round = 0;
function creature(name) {
    const fix = FIX[name];
    const t = tokenOf(fix.creature.replace(/\W+/g, ""), 0);
    t.actor.rollOptions = { all: {}, damage: {} };
    t.actor.toggles = [];
    t.actor.toggleRollOption = async () => {};
    t.actor.items = fix.strikes.map((strike) => ({ type: "melee", name: strike.name, system: { traits: { value: strike.traits }, damageRolls: Object.fromEntries(strike.damage.map((roll, index) => [index, roll])) } }));
    t.actor.uuid += `-${++round}`;
    t.actor.createEmbeddedDocuments = async (type, list) => list.map((data) => { const made = { ...data, type: data.type, async update(changes) { for (const [path, value] of Object.entries(changes)) path.split(".").reduce((at, key, index, keys) => (index === keys.length - 1 ? (at[key] = value) : (at[key] ??= {})), this); }, async delete() { const list = t.actor.itemTypes.effect, at = list.indexOf(this); if (at >= 0) list.splice(at, 1); } }; t.actor.itemTypes.effect.push(made); return made; });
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
const foes = (...names) => { const list = names.map((name, index) => { const token = tokenOf(name, 100 * (index + 1)); token.disposition = 1; return token; }); scene.tokens.push(...list); return list; };
const attack = (src, target, weapon, outcome, total = 30, natural = 10) => live.cardsForRiders({ token: src, actor: src.actor, rolls: [{ total, dice: [{ total: natural }] }], flags: { pf2e: { origin: { uuid: weapon.uuid }, context: { type: "attack-roll", target: { token: target?.uuid ?? null }, outcome, options: [] } } } });
const taken = (victim, weapon, lost = 5) => live.seriesAfterDamage({ token: victim, flags: { pf2e: { context: { type: "damage-taken" }, origin: { uuid: weapon.uuid }, appliedDamage: { uuid: victim.actor.uuid, isHealing: false, updates: lost ? [{ path: "system.attributes.hp.value", value: lost }] : [] } } } });
const fresh = () => { posted.length = 0; warns.length = 0; asked.length = 0; asked.answer = false; };
const summary = () => cards().map((card) => [card.targets.map((t) => t.name).join("+"), card.plan.resolution.check.against?.value ?? card.plan.resolution.check.roll]);

items.set(FIX._effect.uuid, { toObject: () => structuredClone({ name: FIX._effect.name, type: "effect", system: FIX._effect.system }) });
const card = (index = 0) => cards()[index];
const formulas = (c) => c.plan.resolution.outcomes.success.damage.formulas.map((entry) => entry.formula);
const slugs = (c) => c.plan.resolution.outcomes.success.effects.map((entry) => `${entry.slug}${entry.value ? ` ${entry.value}` : ""}`);

test("Blade Barrage (three Strikes): the bleed and off-guard for a creature hit twice, none for one hit once; its sheet's forceful toggle", async () => {
    fresh();
    const c = creature("Blade Barrage | Takatorra (Level 9)");
    assert.deepEqual(c.plan.nativeToggle, { domain: "all", option: "blade-barrage" });
    assert.equal(c.plan.series.count, 3);
    const [a, b] = foes("BA", "BB");
    await live.playAbility(c.item, c.plan, c.t, []);
    const beak = c.weapon("Beak");
    await attack(c.t, a, beak, "success");
    await attack(c.t, b, beak, "success");
    assert.deepEqual(cards(), []);
    await attack(c.t, a, beak, "criticalSuccess");
    assert.deepEqual(cards().map((each) => each.targets[0].name), ["BA"]);
    assert.deepEqual(formulas(card()), ["1d6[persistent,bleed]"]);
    assert.deepEqual(slugs(card()), ["off-guard"]);
    assert.match(card().plan.resolution.outcomes.success.manualInstructions[0], /until its persistent bleed ends/);
});

test("Blade Barrage (five Strikes): its Effect raised for the hits before each Strike; a creature hit twice stunned 1 and off-guard with 2d6 bleed", async () => {
    fresh();
    const c = creature("Blade Barrage | Takatorra (Level 13)");
    assert.equal(c.plan.series.count, 5);
    assert.equal(c.plan.series.hitCounter, FIX._effect.uuid);
    const [a, b] = foes("FA", "FB");
    const w = c.weapon(c.t.actor.items[0].name);
    const badge = () => c.t.actor.itemTypes.effect.map((each) => each.system.badge.value);
    await live.playAbility(c.item, c.plan, c.t, []);
    await attack(c.t, a, w, "success");
    assert.deepEqual(badge(), []);
    await attack(c.t, a, w, "success");
    assert.deepEqual(badge(), [1]);
    await attack(c.t, b, w, "failure");
    assert.deepEqual(badge(), [2]);
    await attack(c.t, b, w, "success");
    assert.deepEqual(badge(), [2]);
    await attack(c.t, a, w, "success");
    assert.deepEqual(badge(), [3]);
    assert.deepEqual(cards().map((each) => each.targets[0].name), ["FA"]);
    assert.deepEqual(formulas(card()), ["2d6[persistent,bleed]"]);
    assert.deepEqual(slugs(card()), ["stunned 1", "off-guard"]);
    assert.equal(card().plan.resolution.outcomes.success.effects[1].duration.anchor, "target-turn");
});

test("Bloody Rebel: each Strike at another creature; a hit's 3 bleed instead of its damage, a critical hit's 6 and off-guard", async () => {
    fresh();
    const c = creature("Bloody Rebel | Franca Laurentz");
    assert.equal(c.plan.series.target, "different");
    const [a, b, d] = foes("RA", "RB", "RC");
    const w = c.weapon(c.t.actor.items[0].name);
    await live.playAbility(c.item, c.plan, c.t, []);
    await attack(c.t, a, w, "success");
    await attack(c.t, a, w, "success");
    assert.ok(warns.some((text) => /different creature/.test(text)));
    await attack(c.t, b, w, "criticalSuccess");
    await attack(c.t, d, w, "failure");
    assert.deepEqual(cards().map((each) => [each.targets[0].name, formulas(each)[0], slugs(each).join()]), [["RA", "3[persistent,bleed]", ""], ["RB", "2*(3)[persistent,bleed]", "off-guard"]]);
    assert.match(c.plan.notes[1], /until after all three/);
});

test("Visceral Reap: its one attack roll against the other targeted foe's AC in its reach; the bleed waits for the damage, then the first creature damaged gets it", async () => {
    for (const [mode, first, x, expected, line] of [["both hit", "success", 200, "VA-both hit", /VB-both hit: 30 against AC 25 — a hit: apply the same damage roll to it/], ["first missed", "failure", 200, "VB-first missed", /VB-first missed: 30 against AC 25 — a hit/], ["out of reach", "success", 500, "VA-out of reach", /isn't within its reach \(10 feet\)/]]) {
        fresh();
        const c = creature("Visceral Reap | Ryhasphinea Arudora");
        const [a, b] = foes(`VA-${mode}`, `VB-${mode}`);
        b.x = x;
        const blade = c.weapon("Scything Blade");
        await live.playAbility(c.item, c.plan, c.t, [a, b]);
        await attack(c.t, a, blade, first);
        assert.ok(posted.some((data) => line.test(data.content ?? "")), mode);
        assert.deepEqual(cards(), [], `${mode}: nothing before the damage`);
        await taken(expected.startsWith("VA") ? a : b, blade, 5);
        assert.deepEqual(cards().map((each) => each.targets[0].name), [expected], mode);
        assert.deepEqual(formulas(card()), ["1d6[persistent,bleed]"]);
    }
    assert.equal(creature("Visceral Reap | Ryhasphinea Arudora").plan.countsAs, 2);
});

// (Recheck B2 on 25bfdf7: Astra's edges — the first creature damaged, not the first hit; the Strike's own creature checked as the other is.)
test("Visceral Reap: a creature shown losing nothing is skipped; a friendly or out-of-reach Strike creature isn't one of them; unknown — the GM chooses, or none", async () => {
    for (const mode of ["resist", "friend", "far"]) {
        fresh();
        const c = creature("Visceral Reap | Ryhasphinea Arudora");
        const [a, b] = foes(`RA-${mode}`, `RB-${mode}`);
        if (mode === "friend") a.disposition = -1;
        if (mode === "far") a.x = 600;
        const blade = c.weapon("Scything Blade");
        await live.playAbility(c.item, c.plan, c.t, [a, b]);
        await attack(c.t, a, blade, "success");
        if (mode !== "resist") assert.ok(posted.some((data) => new RegExp(`RA-${mode} isn't (a foe of it|within its reach)`).test(data.content ?? "")), mode);
        await taken(a, blade, mode === "resist" ? 0 : 5);
        assert.deepEqual(cards(), [], `${mode}: A gets nothing`);
        await taken(b, blade, 5);
        assert.deepEqual(cards().map((each) => [each.targets[0].name, each.plan.lockTargets]), [[`RB-${mode}`, true]], mode);
    }
    // (No damage message before its next attack: the GM is asked about each in turn — no to the first, yes to the second.)
    fresh();
    const c = creature("Visceral Reap | Ryhasphinea Arudora");
    const [a, b] = foes("QA", "QB");
    const blade = c.weapon("Scything Blade");
    await live.playAbility(c.item, c.plan, c.t, [a, b]);
    await attack(c.t, a, blade, "success");
    const answers = [false, true];
    globalThis.foundry.applications.api.DialogV2.confirm = async ({ content }) => { asked.push(content); return answers.shift() ?? false; };
    await attack(c.t, b, blade, "success");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(asked.length, 2);
    assert.match(asked[0], /Was QA the first creature/);
    assert.deepEqual(cards().map((each) => each.targets[0].name), ["QB"]);
    // (No to all: none takes it.)
    fresh();
    const d = creature("Visceral Reap | Ryhasphinea Arudora");
    const [e, f] = foes("NA", "NB");
    await live.playAbility(d.item, d.plan, d.t, [e, f]);
    await attack(d.t, e, d.weapon("Scything Blade"), "success");
    globalThis.foundry.applications.api.DialogV2.confirm = async ({ content }) => { asked.push(content); return false; };
    await attack(d.t, f, d.weapon("Scything Blade"), "success");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual([asked.length, cards()], [2, []]);
    globalThis.foundry.applications.api.DialogV2.confirm = async ({ content }) => { asked.push(content); return asked.answer ?? false; };
});

test("Undead, Attack!: a +15 attack against each target's AC, 2d12 bludgeoning or spirit, magical", () => {
    for (const key of ["Undead, Attack! | Necromancer", "Undead, Attack! | Vye"]) {
        const { plan } = creature(key);
        assert.equal(plan.builtin, "modes");
        assert.deepEqual(plan.modes.map((mode) => [mode.name, mode.plan.resolution.check.modifier, mode.plan.resolution.outcomes.success.damage.formulas[0].formula, mode.plan.resolution.outcomes.criticalSuccess.damage.formulas[0].formula]), [["bodies: bludgeoning", 15, "2d12[bludgeoning]", "2*(2d12)[bludgeoning]"], ["spirits: spirit", 15, "2d12[spirit]", "2*(2d12)[spirit]"]]);
        assert.ok(plan.modes.every((mode) => mode.plan.traits.includes("magical") && mode.plan.recipient.count === null));
        assert.match(plan.notes[1], /Stride up to 20 feet/);
    }
});

// (Follow-up audit B2, finished 2026-12-20: Astra's resume — runtime checks for the two Undead, Attack! ways and Blade Barrage's Daitengu Form.)
const { damageExtras } = await import("../src/live/card.js");
const message = (data) => ({ id: data.id, ...data, flags: structuredClone(data.flags ?? {}), getFlag(scope, key) { return this.flags[scope]?.[key]; },
    async update(changes) { for (const [path, value] of Object.entries(changes)) { const keys = path.split("."); let at = this; for (const key of keys.slice(0, -1)) at = (at[key] ??= {}); at[keys.at(-1)] = value; } return this; } });

test("Undead, Attack! at the table: the GM picks bodies or spirits; each target's own +15 check against its AC (no multiple attack penalty), its damage type, magical", async () => {
    users[0].isSelf = true;
    const rolls = [];
    globalThis.game.pf2e = { Modifier: class { constructor(data) { Object.assign(this, data); } }, CheckModifier: class { constructor(label, _statistic, modifiers) { this.label = label; this.modifiers = modifiers; } },
        Check: { roll: async (check, context) => { rolls.push({ modifiers: check.modifiers.map((each) => each.modifier), type: context.type, dc: context.dc.value, actor: context.actor?.name }); return { total: 30 }; } } };
    try {
        for (const key of ["Undead, Attack! | Necromancer", "Undead, Attack! | Vye"]) {
            for (const [index, way, type] of [[0, "bodies: bludgeoning", "bludgeoning"], [1, "spirits: spirit", "spirit"]]) {
                fresh(); rolls.length = 0;
                const c = creature(key);
                const [a, b] = foes(`UA${index}`, `UB${index}`);
                for (const [foe, ac] of [[a, 25], [b, 31]]) foe.actor.getStatistic = (slug) => (slug === "ac" ? { dc: { value: ac } } : null);
                await live.playAbility(c.item, c.plan, c.t, [a, b]);
                assert.equal(posted.length, 1, key);
                const picker = message(posted[0]);
                assert.deepEqual([picker.flags[ID].card.kind, picker.flags[ID].card.status, picker.flags[ID].card.modes.map((mode) => mode.name)], ["modes", "choose", ["bodies: bludgeoning", "spirits: spirit"]]);
                assert.match(picker.flags[ID].card.warning, /Stride up to 20 feet/);
                await live.asGM(picker, "mode", null, { mode: index });
                const state = picker.flags[ID].card;
                assert.deepEqual([state.kind, state.ability.name, state.check.modifier, state.check.against, state.targets.map((target) => [target.name, target.dc])],
                    ["resolve", `${c.item.name} (${way})`, 15, "ac", [[`UA${index}`, 25], [`UB${index}`, 31]]]);
                assert.deepEqual(state.plan.resolution.outcomes.success.damage.formulas.map((each) => each.formula), [`2d12[${type}]`]);
                assert.deepEqual(state.plan.resolution.outcomes.criticalSuccess.damage.formulas.map((each) => each.formula), [`2*(2d12)[${type}]`]);
                assert.deepEqual(damageExtras(state.plan).rollOptions, ["item:magical"]);
                for (const target of state.targets) await live.asGM(picker, "roll", target.id, {});
                // (PF2e's check at a set +15, a skill check — no attack, so no multiple attack penalty —, against each creature's own AC.)
                assert.deepEqual(rolls, [{ modifiers: [15], type: "skill-check", dc: 25, actor: c.t.actor.name }, { modifiers: [15], type: "skill-check", dc: 31, actor: c.t.actor.name }]);
            }
        }
    } finally { delete globalThis.game.pf2e; users[0].isSelf = undefined; }
});

test("Blade Barrage (Daitengu Form): five Strikes, the Effect's counter, a creature hit twice stunned 1 and off-guard with 2d6 bleed", async () => {
    fresh();
    const c = creature("Blade Barrage | Takatorra (Daitengu Form)");
    assert.deepEqual([c.plan.series.count, c.plan.series.hitCounter], [5, FIX._effect.uuid]);
    const [a, b] = foes("DA", "DB");
    const w = c.weapon(c.t.actor.items[0].name);
    const badge = () => c.t.actor.itemTypes.effect.map((each) => each.system.badge.value);
    await live.playAbility(c.item, c.plan, c.t, []);
    await attack(c.t, a, w, "failure");
    await attack(c.t, b, w, "success");
    assert.deepEqual([badge(), cards()], [[], []]);
    await attack(c.t, a, w, "success");
    assert.deepEqual([badge(), cards()], [[1], []]);
    await attack(c.t, b, w, "criticalSuccess");
    assert.deepEqual([badge(), cards()], [[2], []]);
    // (Its cards when the fifth Strike is made: each creature hit at least twice.)
    await attack(c.t, a, w, "success");
    assert.deepEqual(badge(), [3]);
    assert.deepEqual(cards().map((each) => each.targets[0].name).sort(), ["DA", "DB"]);
    for (const each of cards()) {
        assert.deepEqual(formulas(each), ["2d6[persistent,bleed]"]);
        assert.deepEqual(slugs(each), ["stunned 1", "off-guard"]);
    }
});

// (Recheck B2 on 25bfdf7: Blade Barrage's forceful kept through the last Strike's damage; its five-Strike counter one Effect, in order, for its
// own use only, read back, and gone after the last damage, a last miss, another attack or the next use.)
const damageRoll = (c, weapon, target, actor = c.t.actor) => ({ actor, token: c.t, flags: { pf2e: { origin: { uuid: weapon.uuid }, context: { type: "damage-roll", target: { token: target?.uuid ?? null } } } } });
function withToggles(c) {
    const actor = c.t.actor;
    actor.rollOptions = { all: {}, damage: {} };
    actor.toggleRollOption = async (domain, option, _id, value) => { actor.rollOptions[domain][option] = value; };
    return () => Boolean(actor.rollOptions.all["blade-barrage"]);
}
test("Blade Barrage (three Strikes): forceful on through the last Strike's damage roll; a last miss or another attack puts it back; a GM's own switch kept", async () => {
    for (const mode of ["damage", "miss", "interrupt"]) {
        fresh();
        const c = creature("Blade Barrage | Takatorra (Level 9)");
        const on = withToggles(c);
        const [a] = foes(`TA-${mode}`);
        const beak = c.weapon("Beak");
        await live.playAbility(c.item, c.plan, c.t, []);
        assert.equal(on(), true, mode);
        assert.ok(posted.some((data) => /its 3 Strikes\. It goes back off after the last Strike's damage/.test(data.content ?? "")), mode);
        await attack(c.t, a, beak, "success");
        await attack(c.t, a, beak, "success");
        assert.equal(on(), true, mode);
        if (mode === "interrupt") { await attack(c.t, a, c.weapon("Bow", true), "success"); assert.equal(on(), false, mode); continue; }
        await attack(c.t, a, beak, mode === "miss" ? "failure" : "success");
        assert.equal(on(), mode !== "miss", `${mode}: after the last attack roll`);
        if (mode === "damage") {
            await live.toggleAfterDamage(damageRoll(c, c.weapon("Talon"), a));
            assert.equal(on(), true, "another weapon's damage keeps it");
            await live.toggleAfterDamage(damageRoll(c, beak, a));
            assert.equal(on(), false, "the last Strike's damage puts it back");
        }
    }
    fresh();
    const c = creature("Blade Barrage | Takatorra (Level 9)");
    const on = withToggles(c);
    c.t.actor.rollOptions.all["blade-barrage"] = true;
    const [a] = foes("TP");
    const beak = c.weapon("Beak");
    await live.playAbility(c.item, c.plan, c.t, []);
    for (let i = 0; i < 3; i++) await attack(c.t, a, beak, "failure");
    assert.equal(on(), true, "the GM's own switch stays on");
});

function counterCreature(name = "Blade Barrage | Takatorra (Level 13)") {
    const c = creature(name);
    const [a] = foes(`CA${round}`);
    const w = c.weapon(c.t.actor.items[0].name);
    const badge = () => c.t.actor.itemTypes.effect.map((each) => each.system.badge.value);
    return { c, a, w, badge, start: () => live.playAbility(c.item, c.plan, c.t, []), hit: () => attack(c.t, a, w, "success") };
}
test("Blade Barrage (five Strikes): concurrent hits make one Effect in order; a vetoed create or update is told with the bonus by hand; the next use starts clean", async () => {
    fresh();
    let x = counterCreature();
    const make = x.c.t.actor.createEmbeddedDocuments;
    x.c.t.actor.createEmbeddedDocuments = async (...args) => { await new Promise((resolve) => setTimeout(resolve, 15)); return make(...args); };
    await x.start(); await x.hit();
    await Promise.all([x.hit(), x.hit()]);
    assert.deepEqual([x.badge(), warns], [[2], []]);
    fresh();
    x = counterCreature();
    x.c.t.actor.createEmbeddedDocuments = async () => [];
    await x.start(); await x.hit(); await x.hit();
    assert.deepEqual(x.badge(), []);
    assert.match(warns.join(" "), /couldn't be set to 1 — \+2 circumstance damage on this Strike by hand/);
    fresh();
    x = counterCreature();
    await x.start(); await x.hit(); await x.hit();
    x.c.t.actor.itemTypes.effect[0].update = async () => null;
    await x.hit();
    assert.deepEqual(x.badge(), [1]);
    assert.match(warns.join(" "), /couldn't be set to 2 — \+4/);
    fresh();
    x = counterCreature();
    await x.start(); await x.hit(); await x.hit(); await x.hit();
    assert.deepEqual(x.badge(), [2]);
    await x.start();
    assert.deepEqual(x.badge(), [], "the next use: the earlier counter gone before its first Strike");
    await x.hit();
    assert.deepEqual(x.badge(), []);
});

test("Blade Barrage (five Strikes): kept through the fifth Strike's damage — only that weapon's damage by that creature releases it; a last miss or another attack releases it; a GM's own Effect left alone", async () => {
    for (const mode of ["matching", "unrelated", "otherWeapon", "miss", "interrupt", "next"]) {
        fresh();
        const x = counterCreature();
        await x.start();
        for (let i = 0; i < 4; i++) await x.hit();
        if (mode === "interrupt") { await attack(x.c.t, x.a, x.c.weapon("Bow", true), "success"); assert.deepEqual(x.badge(), [], mode); continue; }
        await attack(x.c.t, x.a, x.w, mode === "miss" ? "failure" : "success");
        if (mode === "miss") { assert.deepEqual(x.badge(), [], mode); continue; }
        assert.deepEqual(x.badge(), [4], mode);
        if (mode === "next") { await attack(x.c.t, x.a, x.w, "success"); assert.deepEqual(x.badge(), [], mode); continue; }
        if (mode === "unrelated") await live.counterAfterDamage({ actor: x.a.actor, flags: { pf2e: { context: { type: "damage-roll" } } } });
        else await live.counterAfterDamage(damageRoll(x.c, mode === "matching" ? x.w : { uuid: "Item.other" }, x.a));
        assert.deepEqual(x.badge(), mode === "matching" ? [] : [4], mode);
    }
    fresh();
    const x = counterCreature();
    x.c.t.actor.itemTypes.effect.push({ name: "Effect: Blade Barrage", type: "effect", _stats: { compendiumSource: FIX._effect.uuid }, system: { badge: { type: "counter", value: 7 } }, flags: {} });
    await x.start(); await x.hit(); await x.hit();
    assert.deepEqual(x.badge(), [7]);
    assert.match(warns.join(" "), /already has an Effect: Blade Barrage the module didn't place — it's left as it is; its counter should be 1/);
});

// (Recheck B2 2 on 1d27c9b: a counter waiting for the fifth Strike's damage goes with its turn, encounter or combatant; another encounter's
// turn keeps it.)
test("Blade Barrage (five Strikes): the turn's end, the encounter's end or its combatant's removal releases a counter waiting for its last damage", async () => {
    for (const name of ["Blade Barrage | Takatorra (Level 13)", "Blade Barrage | Takatorra (Daitengu Form)"]) for (const mode of ["turn", "ended", "removed", "other"]) {
        fresh();
        const x = counterCreature(name);
        const combat = (game.combat = { id: `cb-${mode}`, round: 1, turn: 0, started: true, combatants: [{ token: x.c.t }] });
        await x.start();
        for (let i = 0; i < 5; i++) await x.hit();
        assert.deepEqual(x.badge(), [4], mode);
        combat.turn++;
        if (mode === "removed") await live.dropCombatant({ parent: combat, tokenId: x.c.t.id });
        else await live.togglesAtTurn(mode === "other" ? { ...combat, id: "elsewhere" } : combat, mode === "ended");
        assert.deepEqual(x.badge(), mode === "other" ? [4] : [], `${name} ${mode}`);
        game.combat = null;
    }
});

test("Visceral Reap: registered before its GM note; a damage message without damage data is ignored; the next use asks about the last at once; a late answer leaves the newer use alone", async () => {
    const tick = () => new Promise((resolve) => setTimeout(resolve, 10));
    for (const mode of ["slowNote", "noApplied", "nextUse", "overlap"]) {
        fresh();
        const c = creature("Visceral Reap | Ryhasphinea Arudora");
        const [a, b] = foes(`WA-${mode}`, `WB-${mode}`);
        const w = c.weapon("Scything Blade");
        const use = () => live.playAbility(c.item, c.plan, c.t, [a, b]);
        let unlock; const gate = new Promise((resolve) => { unlock = resolve; });
        const create = ChatMessage.create;
        await use();
        if (mode === "slowNote") ChatMessage.create = async (data) => { if (!data.flags?.["pf2e-automatic-ability-resolution"]?.card) await gate; return create(data); };
        const first = attack(c.t, a, w, "success");
        await tick();
        if (mode === "noApplied") await live.seriesAfterDamage({ token: a, flags: { pf2e: { context: { type: "damage-taken" }, origin: { uuid: w.uuid } } } });
        let late = null;
        if (mode === "overlap") globalThis.foundry.applications.api.DialogV2.confirm = async ({ content }) => { asked.push(content); await gate; return true; };
        if (mode === "nextUse" || mode === "overlap") { await use(); await tick(); assert.ok(asked.length >= 1, `${mode}: asked at the next use`); assert.match(asked[0], new RegExp(`Was WA-${mode} the first`)); }
        if (mode === "overlap") late = attack(c.t, a, w, "success");
        await tick();
        if (mode !== "nextUse") await taken(a, w, 5);
        unlock(); await Promise.all([first, late]); await tick();
        ChatMessage.create = create;
        const names = cards().map((each) => each.targets[0].name);
        if (mode === "nextUse") assert.deepEqual(names, [], mode);
        else if (mode === "overlap") assert.deepEqual(names, [`WA-${mode}`, `WA-${mode}`], "the newer use's own card from its damage, and the earlier one's from the GM's late yes");
        else assert.deepEqual(names, [`WA-${mode}`], mode);
        globalThis.foundry.applications.api.DialogV2.confirm = async ({ content }) => { asked.push(content); return asked.answer ?? false; };
    }
});
