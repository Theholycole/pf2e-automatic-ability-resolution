// (2026-12-20, saves audit "State" family) A stance or buff PF2e holds as the ability's own switch: PF2e's effect turning that switch on for the
// printed time; a requirement the GM confirms first.
import test from "node:test";
import assert from "node:assert/strict";

const created = [];
const notes = [];
let answer = true;
const users = [{ id: "gm", isGM: true }];
Object.assign(globalThis, {
    Hooks: { on() {}, callAll() {} },
    ui: { notifications: { error() {}, warn() {} } },
    game: { user: users[0], users: Object.assign(users, { activeGM: users[0] }), modules: { get: () => null }, messages: new Map(), time: { worldTime: 0 }, combat: null },
    document: { getElementById: () => true, querySelectorAll: () => [] },
    foundry: { applications: { api: { DialogV2: { confirm: async () => answer } } }, utils: { deepClone: structuredClone } },
    ChatMessage: { getWhisperRecipients: () => [users[0]], getSpeaker: () => ({ alias: "Murschen" }), create: async (data) => { notes.push(data); return { id: `n${notes.length}`, ...data }; } },
    fromUuidSync: () => null,
    fromUuid: async () => null
});
users[0].isSelf = true;
const { nativeToggle } = await import("../src/compiler/save-assist.js");
const live = await import("../scripts/live.js");

const action = (name, html, rules, { traits = [], type = "action" } = {}) => ({ type: "action", name, system: { slug: name.toLowerCase().replace(/\W+/g, "-"), actionType: { value: type }, actions: { value: 1 }, traits: { value: traits }, description: { value: html }, rules } });
const toggle = (option) => ({ key: "RollOption", domain: "all", option, toggleable: true });

test("stance, a minute, the end of its turn, the start of its next: PF2e's switch for that time", () => {
    const stance = nativeToggle(action("Red Ruin Stance", "<p>Murschen takes the stance of the red ruin.</p>", [toggle("red-ruin-stance"), { key: "Strike", predicate: ["red-ruin-stance"] }], { traits: ["stance"] }));
    assert.deepEqual([stance.builtin, stance.model.rounds, stance.stance, stance.model.toggle, stance.confirmRequires], ["self-effect", null, true, ["red-ruin-stance"], undefined]);
    const minute = nativeToggle(action("Sticky Poison", "<p><strong>Requirements</strong> Qormintur has a free hand</p><p><strong>Effect</strong> The weapon deals an additional @Damage[2d10[poison]] damage for 1 minute.</p>", [toggle("sticky-poison"), { key: "DamageDice", predicate: ["sticky-poison"] }]));
    assert.deepEqual([minute.model.rounds, minute.confirmRequires], [10, true]);
    assert.equal(nativeToggle(action("Divine Weapon", "<p>Until the end of Alceo's turn, his morningstar Strikes deal an extra 2d4 spirit damage.</p>", [{ key: "DamageDice", selector: "morningstar-damage", predicate: ["divine-weapon"] }, toggle("divine-weapon")])).model.rounds, 0);
    assert.equal(nativeToggle(action("Ancestral Guardian", "<p>Its AC increases to 34 until the start of its next turn.</p>", [toggle("ancestral-guardian"), { key: "FlatModifier", predicate: ["ancestral-guardian"] }])).model.rounds, 1);
});

test("not a form, a chosen foe, an activity, a time PF2e can't keep, a switch with ways, or rules not waiting on it", () => {
    const rules = (option) => [toggle(option), { key: "DamageDice", predicate: [option] }];
    assert.equal(nativeToggle(action("Change Shape", "<p>It changes into a wolf for 1 minute.</p>", rules("change-shape"), { traits: ["polymorph"] })), null);
    assert.equal(nativeToggle(action("Smite", "<p>Bugark chooses one enemy he can see. Until the start of his next turn, his Strikes against that foe deal 6 more.</p>", rules("smite"))), null);
    assert.equal(nativeToggle(action("Takedown", "<p>She attempts an Athletics check to Trip a creature, her weapon fatal d10 until the end of her turn.</p>", rules("takedown"))), null);
    assert.equal(nativeToggle(action("Focus", "<p>Its Strikes deal 2d8 more. These effects end when it moves from its square.</p>", rules("focus"), { traits: ["stance"] })), null);
    assert.equal(nativeToggle(action("Ley Line", "<p>It deals an additional 2d6 force with each of its next successful fangs Strike for 1 minute.</p>", rules("ley"))), null);
    assert.equal(nativeToggle(action("Way", "<p>For 1 minute it deals more.</p>", [{ ...toggle("way"), suboptions: [{ value: "a" }, { value: "b" }] }, { key: "DamageDice", predicate: ["way:a"] }])), null);
    assert.equal(nativeToggle(action("Loose", "<p>For 1 minute it deals more.</p>", [toggle("loose"), { key: "DamageDice", predicate: [] }])), null);
    assert.equal(nativeToggle(action("Reacting", "<p>For 1 minute it deals more.</p>", rules("reacting"), { type: "reaction" })), null);
});

const murschen = () => {
    const actor = { uuid: "Actor.m", name: "Murschen", itemTypes: { melee: [], effect: [] }, async createEmbeddedDocuments(_type, data) { created.push(...data); return data; }, async deleteEmbeddedDocuments() {} };
    return actor;
};

test("played: an effect with only the named switch on, for the stance's time; a no from the GM makes nothing", async () => {
    const actor = murschen();
    const item = { ...action("Red Ruin Stance", "<p>stance</p>", [toggle("red-ruin-stance"), toggle("other"), { key: "Strike", predicate: ["red-ruin-stance"] }], { traits: ["stance"] }), uuid: "Item.r", img: null, actor };
    const plan = nativeToggle({ ...item, system: { ...item.system, rules: [toggle("red-ruin-stance"), { key: "Strike", predicate: ["red-ruin-stance"] }] } });
    await live.playAbility(item, plan, { uuid: "Token.m", name: "Murschen", actor, document: { uuid: "Token.m" } }, []);
    const effect = created.at(-1);
    assert.deepEqual(effect.system.rules.map((rule) => [rule.key, rule.option, rule.toggleable ?? false]), [["RollOption", "red-ruin-stance", false]]);
    assert.equal(effect.system.duration.unit, "unlimited");
    created.length = 0;
    answer = false;
    const poison = { ...action("Sticky Poison", "<p><strong>Requirements</strong> a free hand</p><p><strong>Effect</strong> 2d10 poison for 1 minute.</p>", [toggle("sticky-poison"), { key: "DamageDice", predicate: ["sticky-poison"] }]), uuid: "Item.p", img: null, actor };
    await live.playAbility(poison, nativeToggle(poison), { uuid: "Token.m", name: "Murschen", actor, document: { uuid: "Token.m" } }, []);
    assert.equal(created.length, 0);
    assert.match(notes.at(-1)?.content ?? "", /not used/);
    answer = true;
    await live.playAbility(poison, nativeToggle(poison), { uuid: "Token.m", name: "Murschen", actor, document: { uuid: "Token.m" } }, []);
    assert.deepEqual([created.at(-1)?.system.duration.value, created.at(-1)?.system.duration.unit], [1, "minutes"]);
});

// (Recheck 30) One weapon printed with a switch for every Strike, a per-Strike choice, endings PF2e can't see: manual. Nested damage labels kept.
test("the weapon or bomb with a broad switch, 'can choose', knockout endings: manual; a splash tag's label read whole", () => {
    const broad = (option, selector = "strike-damage") => [toggle(option), { key: "DamageDice", selector, predicate: [option] }];
    assert.equal(nativeToggle(action("Sticky Poison", "<p>The weapon deals an additional 2d10 poison damage for 1 minute.</p>", broad("sticky"))), null);
    assert.equal(nativeToggle(action("Infusion", "<p>Until the end of Ashrin's turn, the bomb deals an extra 3d8 void damage.</p>", [toggle("inf"), { key: "DamageDice", selector: "damage", predicate: ["item:trait:bomb", "inf"] }])), null);
    assert.equal(nativeToggle(action("Wind Touch", "<p>He imbues a weapon he's holding until the start of his next turn.</p>", broad("wind"))), null);
    assert.ok(nativeToggle(action("Divine Weapon", "<p>Until the end of his turn, his morningstar Strikes deal an additional 2d4 spirit damage.</p>", broad("dw", "morningstar-damage"))));
    assert.ok(nativeToggle(action("Channel", "<p>She Interacts to draw a weapon. While she is in this stance, her melee Strikes deal 2d8 fire.</p>", broad("ch"), { traits: ["stance"] })));
    assert.equal(nativeToggle(action("Break Bottle", "<p>For the next 1 minute when he makes a fist Strike, he can choose for the Strike to lose the unarmed trait.</p>", broad("bb", "fist-damage"))), null);
    assert.equal(nativeToggle(action("Wolf Stance", "<p>He remains in the stance until he is knocked out or is no longer in combat.</p>", [toggle("wolf"), { key: "Strike", predicate: ["wolf"] }], { traits: ["stance"] })), null);
    const cascade = nativeToggle(action("Arcane Cascade", "<p>Its melee Strikes deal @Damage[(4[splash])[fire]]{4 splash fire} damage to foes adjacent to its target.</p>", [toggle("ac"), { key: "FlatModifier", selector: "melee-strike-damage", predicate: ["ac"] }], { traits: ["stance"] }));
    assert.match(cascade.gmText, /deal 4 splash fire damage to foes/);
    assert.doesNotMatch(cascade.gmText, /[\]}]/);
});

test("an 'until the end of its turn' effect: linked and described, marked with its turn, retired as that turn ends; a manual switch stays", async () => {
    created.length = 0;
    notes.length = 0;
    const effects = [];
    const actor = { uuid: "Actor.y", name: "Yobnobby", itemTypes: { melee: [], effect: effects }, async createEmbeddedDocuments(_type, data) { for (const entry of data) { const effect = { id: `e${effects.length + 1}`, ...entry }; effects.push(effect); created.push(entry); } return data; }, async deleteEmbeddedDocuments(_type, ids) { for (const id of ids) effects.splice(effects.findIndex((effect) => effect.id === id), 1); } };
    const combatant = { id: "c1", actor, token: { id: "Token.y", uuid: "Token.y" } };
    const combat = { id: "fight", started: true, round: 1, turn: 0, combatant, combatants: [combatant] };
    game.combat = combat;
    const claws = { ...action("Extend Claws", "<p>Granting her reach 10 feet until the end of her turn.</p>", [toggle("extend-claws"), { key: "ItemAlteration", predicate: ["extend-claws"] }]), uuid: "Item.claws", img: null, actor };
    await live.playAbility(claws, nativeToggle(claws), { uuid: "Token.y", id: "Token.y", name: "Yobnobby", actor, document: { uuid: "Token.y", id: "Token.y" } }, []);
    const effect = effects.at(-1);
    assert.deepEqual(effect.flags["pf2e-automatic-ability-resolution"].turnEnd, { combatId: "fight", combatantId: "c1", round: 1, turn: 0 });
    assert.match(effect.system.description.value, /@UUID\[Item\.claws\]\{Extend Claws\}/);
    assert.match(notes.at(-1).content, /Anything else printed is yours/);
    assert.deepEqual(notes.at(-1).whisper, ["gm"]);
    effects.push({ id: "manual", name: "Something else", flags: {} });
    await live.retireTurnEffects(combat);
    assert.equal(effects.length, 2, "still its turn: kept");
    combat.turn = 1;
    await live.retireTurnEffects(combat);
    assert.deepEqual(effects.map((entry) => entry.id), ["manual"]);
    // (A stance or a next-turn buff isn't marked.)
    const guard = { ...action("Ancestral Guardian", "<p>Its AC increases to 34 until the start of its next turn.</p>", [toggle("ag"), { key: "FlatModifier", predicate: ["ag"] }]), uuid: "Item.ag", img: null, actor };
    await live.playAbility(guard, nativeToggle(guard), { uuid: "Token.y", id: "Token.y", name: "Yobnobby", actor, document: { uuid: "Token.y", id: "Token.y" } }, []);
    assert.equal(effects.at(-1).flags["pf2e-automatic-ability-resolution"].turnEnd, undefined);
    // (The encounter ending retires a marked one.)
    combat.turn = 1;
    await live.playAbility(claws, nativeToggle(claws), { uuid: "Token.y", id: "Token.y", name: "Yobnobby", actor, document: { uuid: "Token.y", id: "Token.y" } }, []);
    await live.retireTurnEffects(combat, true);
    assert.equal(effects.some((entry) => entry.flags?.["pf2e-automatic-ability-resolution"]?.turnEnd), false);
    game.combat = null;
});

// (Recheck 31) Two tokens of one linked actor in two encounters: the turn of the token used; a removed combatant's own mark goes; no effect,
// no "is on" whisper; Sappil's two-handed temporary Hit Points left manual, Ivarsa's kept.
test("the using token's encounter, a removed combatant's mark, the whisper only on a made effect, conditional temporary HP manual", async () => {
    notes.length = 0;
    const effects = [];
    const actor = { uuid: "Actor.y", name: "Yobnobby", itemTypes: { melee: [], effect: effects }, async createEmbeddedDocuments(_type, data) { for (const entry of data) effects.push({ id: `e${effects.length + 1}`, ...entry }); return data; }, async deleteEmbeddedDocuments(_type, ids) { for (const id of ids) effects.splice(effects.findIndex((effect) => effect.id === id), 1); } };
    const a = { id: "ca", actor, token: { uuid: "Scene.s.Token.A" } };
    const b = { id: "cb", actor, token: { uuid: "Scene.t.Token.B" } };
    const fightA = { id: "A", started: true, round: 1, turn: 0, combatant: a, combatants: [a] };
    const fightB = { id: "B", started: true, round: 3, turn: 0, combatant: b, combatants: [b] };
    game.combats = { contents: [fightA, fightB] };
    game.combat = fightA;
    const claws = { ...action("Extend Claws", "<p>Granting her reach 10 feet until the end of her turn.</p>", [toggle("extend-claws"), { key: "ItemAlteration", predicate: ["extend-claws"] }]), uuid: "Item.claws", img: null, actor };
    await live.playAbility(claws, nativeToggle(claws), { uuid: "Scene.t.Token.B", name: "Yobnobby", actor, document: { uuid: "Scene.t.Token.B" } }, []);
    assert.deepEqual(effects.at(-1).flags["pf2e-automatic-ability-resolution"].turnEnd, { combatId: "B", combatantId: "cb", round: 3, turn: 0 });
    fightB.turn = 1;
    await live.retireTurnEffects(fightB);
    assert.equal(effects.length, 0, "B's turn over: gone");
    fightB.turn = 0;
    await live.playAbility(claws, nativeToggle(claws), { uuid: "Scene.t.Token.B", name: "Yobnobby", actor, document: { uuid: "Scene.t.Token.B" } }, []);
    effects.push({ id: "manual", flags: {} });
    fightB.combatants = [];
    await live.retireTurnEffects(fightB, true, b);
    assert.deepEqual(effects.map((effect) => effect.id), ["manual"]);
    game.combats = undefined;
    game.combat = null;
    notes.length = 0;
    const empty = { ...actor, itemTypes: { melee: [], effect: [] }, async createEmbeddedDocuments() { return []; } };
    const stance = { ...action("Red Ruin Stance", "<p>stance</p>", [toggle("rr"), { key: "Strike", predicate: ["rr"] }], { traits: ["stance"] }), uuid: "Item.rr", img: null, actor: empty };
    await live.playAbility(stance, nativeToggle(stance), { uuid: "Token.e", name: "E", actor: empty, document: { uuid: "Token.e" } }, []);
    assert.equal(notes.some((note) => /is on/.test(note.content)), false);
    const hp = (html) => nativeToggle(action("Arcane Cascade", html, [toggle("ac"), { key: "TempHP", value: 1, predicate: ["ac"] }], { traits: ["stance"] }));
    assert.equal(hp("<p>When he enters Arcane Cascade and at the start of each of his turns, if he's wielding a melee weapon in two hands, he gains 1 temporary HP.</p>"), null);
    assert.ok(hp("<p>When she enters this stance and at the beginning of each of her turns while she's in it, Ivarsa gains 6 temporary Hit Points.</p>"));
});

// (Recheck 32) No token, its turn in two encounters: nothing made, the GM asked to use it from its token.
test("tokenless with two active encounters: no unmarked end-of-turn effect, a GM note", async () => {
    notes.length = 0;
    const effects = [];
    const actor = { uuid: "Actor.y", name: "Yobnobby", itemTypes: { melee: [], effect: effects }, async createEmbeddedDocuments(_type, data) { effects.push(...data); return data; }, async deleteEmbeddedDocuments() {} };
    const fight = (id) => { const combatant = { id: `c${id}`, actor, token: { uuid: `Scene.${id}.Token.${id}` } }; return { id, started: true, round: 1, turn: 0, combatant, combatants: [combatant] }; };
    game.combats = { contents: [fight("A"), fight("B")] };
    const claws = { ...action("Extend Claws", "<p>Granting her reach 10 feet until the end of her turn.</p>", [toggle("extend-claws"), { key: "ItemAlteration", predicate: ["extend-claws"] }]), uuid: "Item.claws", img: null, actor };
    await live.playAbility(claws, nativeToggle(claws), null, []);
    assert.equal(effects.length, 0);
    assert.match(notes.at(-1).content, /use it from its token/);
    game.combats = undefined;
});

// (State family) Stone Throes: a card putting Petrified on itself, the printed words for the GM; a near miss not taken.
test("Stone Throes: Petrified on itself on Apply; other stone words not taken", async () => {
    const { selfPetrify } = await import("../src/compiler/save-assist.js");
    const stone = selfPetrify(action("Stone Throes", "<p>Thessekka turns her own body into solid stone like a statue and immediately becomes Petrified. Any creature grabbed or restrained by her becomes Immobilized; to get free, the creature must succeed at a @Check[acrobatics|dc:36] check to Escape.</p>", []));
    assert.deepEqual([stone.targeting.target, stone.resolution.outcomes.success.effects.map((effect) => effect.slug), stone.privateWords], ["self", ["petrified"], true]);
    assert.equal(selfPetrify(action("Stone Skin", "<p>The golem turns its skin to stone, gaining resistance 5.</p>", [])), null);
    assert.equal(selfPetrify(action("Stone Throes", "<p>It turns its own body into solid stone like a statue and immediately becomes Petrified.</p>", [], { type: "reaction" })), null);
});

// (State family) A Change Shape into a damaging swarm: the change the GM's, the swarm's damage its own basic Reflex save card.
test("Change Shape into a swarm: two ways, the change by hand and the swarm's basic save", async () => {
    const { compileAbility } = await import("../src/compiler/index.js");
    const html = "<p>Vikandian transforms into a swarm of rats. He gains a land Speed of 30 feet. Each enemy in his space takes @Damage[2d10[piercing]] damage (@Check[reflex|dc:26|basic] save). A creature that fails the save is exposed to plague of ancients.</p><p>@Localize[PF2E.NPC.Abilities.Glossary.ChangeShape]</p>";
    const plan = compileAbility(action("Change Shape", html, [], { traits: ["polymorph"] }), {});
    assert.equal(plan.builtin, "modes");
    assert.deepEqual(plan.modes.map((mode) => mode.name), ["Change shape", "Swarm damage"]);
    assert.equal(plan.modes[0].plan.builtin, "no-effect");
    const check = plan.modes[1].plan.resolution.check;
    assert.deepEqual([check.statistic, check.basic, check.against.value], ["reflex", true, 26]);
    assert.ok(plan.modes[1].plan.notes.some((note) => /plague of ancients/.test(note)));
    const plainShape = compileAbility(action("Change Shape", "<p>It takes the shape of a wolf.</p><p>@Localize[PF2E.NPC.Abilities.Glossary.ChangeShape]</p>", [], { traits: ["polymorph"] }), {});
    assert.equal(plainShape.builtin, "no-effect");
});
