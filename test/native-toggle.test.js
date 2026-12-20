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
    assert.equal(nativeToggle(action("Fiendish Infusion", "<p>Until the end of Ashrin's turn, the bomb deals an extra 3d8 void damage.</p>", [{ key: "DamageDice", predicate: ["item:trait:bomb", "fiendish-infusion"] }, toggle("fiendish-infusion")])).model.rounds, 0);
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
