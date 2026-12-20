// (2026-12-20, saves audit "Variable" family) Focused Breath Weapon: its damage type the monster's pick, 2 rounds before again; Palm Flurry: damage by
// actions spent on every adjacent creature.
import test from "node:test";
import assert from "node:assert/strict";

const { compileAbility } = await import("../src/compiler/index.js");
const play = (name, html, actions = 2) => { const actor = { name: "M", items: [] }; return compileAbility({ type: "action", name, system: { slug: null, actionType: { value: "action" }, actions: { value: actions }, traits: { value: [] }, description: { value: html }, rules: [] }, actor }, { actor, pack: "age-of-ashes-bestiary" }); };

test("Focused Breath Weapon: one roll, a type of five, recharge 2 rounds", () => {
    const b = play("Focused Breath Weapon", "<p>The manifestation breathes a blast of energy that deals 12d12 damage in a @Template[line|distance:90] (@Check[reflex|dc:44|basic|options:area-effect] save). The type of damage this Breath Weapon deals can be @Damage[12d12[acid]|options:area-damage]{acid}, @Damage[12d12[cold]|options:area-damage]{cold}, @Damage[12d12[electricity]|options:area-damage]{electricity}, @Damage[12d12[fire]|options:area-damage]{fire}, or @Damage[12d12[poison]|options:area-damage]{poison}, as chosen by the manifestation when it attacks. The manifestation can't use its focused Breath Weapon again for 2 rounds, and the next time it uses its Breath Weapon, it must deal a different type of damage than the previous usage.</p>");
    assert.deepEqual([b.resolution.check.against.value, b.resolution.casterChoice.values, b.trigger.recharge, b.targeting.area], [44, ["acid", "cold", "electricity", "fire", "poison"], { formula: "2", unit: "rounds" }, { type: "line", value: 90 }]);
});

test("Palm Flurry: 1d8/2d8/3d8 by actions, all adjacent creatures", () => {
    const f = play("Palm Flurry", "<p>Paunnima makes a dizzying number of palm Strikes, dealing @Damage[1d8[bludgeoning]] damage to all adjacent creatures. For each additional action she uses as part of Palm Flurry, the damage increases by 1d8 (@Damage[2d8[bludgeoning]]{2 actions}, @Damage[3d8[bludgeoning]]{3 actions}). Regardless of how many actions she uses, the targets can attempt a @Check[reflex|dc:30|basic] save.</p>", null);
    assert.deepEqual(Object.values(f.resolution.native.byActions).map((entry) => entry.sharedDamage.components[0].formula), ["1d8[bludgeoning]", "2d8[bludgeoning]", "3d8[bludgeoning]"]);
    assert.deepEqual(f.targeting.area, { type: "emanation", value: 5 });
});

test("Vomit Flotsam: its Fortitude DC; Pick a Card: the die picks the suit's result", () => {
    const actor = { name: "Floodslain", items: [], system: { saves: { fortitude: { value: 12 } } } };
    const v = compileAbility({ type: "action", name: "Vomit Flotsam", system: { slug: null, actionType: { value: "action" }, actions: { value: 2 }, traits: { value: [] }, rules: [], description: { value: "<p>A floodslain creature's body is filled with debris from their horrific death, which they can spew at their enemies. The floodslain vomits flotsam in a @Template[type:cone|distance:15]. Any creature in the area takes @Damage[3d8[bludgeoning]|options:area-damage] damage with a @Check[type:reflex|against:fortitude|basic|options:area-effect] save against the floodslain's Fortitude DC.</p>" } }, actor }, { actor, pack: "triumph-of-the-tusk-bestiary" });
    assert.deepEqual([v.resolution.check.against.value, v.resolution.check.basic], [22, true]);
    assert.deepEqual([v.saveOptions, v.damageOptions], [["area-effect"], ["area-damage"]]);
    const moxie = { name: "Moxie", items: [] };
    const rows = ["<p><strong>1—Hammer:</strong> (void) The target becomes @UUID[Compendium.pf2e.conditionitems.Item.MIRkyAjyBeXivMa7]{Enfeebled 1} for 24 hours.</p>", "<p><strong>2—Star:</strong> (healing, vitality) The target regains @Damage[20[healing,vitality]|shortLabel] HP.</p>"];
    const card = compileAbility({ type: "action", name: "Pick a Card, Any Card", system: { slug: null, actionType: { value: "action" }, actions: { value: 1 }, traits: { value: ["occult"] }, rules: [], description: { value: `<p>Mister Moxie designates an adjacent living creature who must pick a card from his deck of harrow cards. The creature rolls [[/gmr 1d2#suit]] to determine the suit of the card drawn to determine the effect.</p>${rows.join("")}` } }, actor: moxie }, { actor: moxie, pack: "bastion-of-blasphemies-bestiary" });
    assert.deepEqual([card.random.formula, card.modes.map((mode) => mode.name)], ["1d2", ["1: Hammer", "2: Star"]]);
    assert.deepEqual(card.modes[0].plan.resolution.outcomes.success.effects.map((e) => [e.slug, e.value, e.duration.value, e.duration.unit]), [["enfeebled", 1, 24, "hours"]]);
    assert.deepEqual(card.modes[1].plan.resolution.outcomes.success.effects, [{ kind: "heal", amount: 20 }]);
    assert.deepEqual([card.recipient, card.random.gm], [{ count: 1, living: true, within: 5 }, true]);
});

test("Blood Offering: its own Hit Points; Blood Storm: splash on every adjacent creature when cut", () => {
    const actor = { name: "M", items: [] };
    const make = (name, type, html) => compileAbility({ type: "action", name, system: { slug: null, actionType: { value: type }, actions: { value: type === "reaction" ? null : 1 }, traits: { value: [] }, rules: [], description: { value: html } }, actor }, { actor, pack: "pfs-season-4-bestiary" });
    const o = make("Blood Offering", "free", "<p><strong>Frequency</strong> once per round</p>\n<hr />\n<p><strong>Effect</strong> The blood mage cuts themself and takes @Damage[8[slashing]] damage. If the blood mage's next action is to Cast a Spell, the action can't be disrupted, and if the spell has a range, the blood mage can increase that spell's range by 30 feet.</p>");
    assert.deepEqual([o.targeting.target, o.lockTargets, o.resolution.outcomes.success.damage.formulas], ["self", true, [{ formula: "8[slashing]" }]]);
    const b = make("Blood Storm", "reaction", "<p><strong>Frequency</strong> once per day</p>\n<p><strong>Trigger</strong> Akki takes piercing or slashing damage</p><hr /><p><strong>Effect</strong> Akki's blood sprays from the wound, forming a crimson cloud laced with tiny lightning bolts. Adjacent creatures take @Damage[(1[splash])[electricity]]{1 electricity splash} damage, and Akki is @UUID[Compendium.pf2e.conditionitems.Item.DmAIPqOBomZ7H95W]{Concealed} until the end of her next turn.</p>");
    assert.deepEqual([b.trigger.event, b.trigger.damageTypes, b.targeting.area, b.targeting.around], ["damaged", ["piercing", "slashing"], { type: "emanation", value: 5 }, true]);
});

test("Expert Overdrive: its own Crafting check, the linked effect, fire on a critical failure; Cackling Coven at its turn; self cards fixed", () => {
    const actor = { name: "Y", items: [] };
    const make = (name, type, html) => compileAbility({ type: "action", name, system: { slug: null, actionType: { value: type }, actions: { value: type === "action" ? 1 : null }, traits: { value: [] }, rules: [], description: { value: html } }, actor }, { actor, pack: "shades-of-blood-bestiary" });
    const e = make("Expert Overdrive", "action", "<p><strong>Frequency</strong> once per round</p><hr /><p><strong>Effect</strong> Yobnobby attempts a @Check[crafting|dc:18] check.</p><hr /><p><strong>Critical Success</strong> Yobnobby's Strikes deal an additional 5 damage for 1 minute. After this effect ends, Yobnobby can't use Expert Overdrive for 1 minute.</p>\n<p><strong>Success</strong> As critical success, but only an additional 3 damage.</p>\n<p><strong>Failure</strong> Nothing happens.</p>\n<p><strong>Critical Failure</strong> Yobnobby's gizmos catch on fire! She takes @Damage[3[fire]] damage and can't use Expert Overdrive again for 1 minute.</p>\n<p>@UUID[Compendium.pf2e.bestiary-effects.Item.EIERHL5oo4OlBkAZ]{Effect: Yobnobby Overdrive}</p>");
    assert.deepEqual([e.resolution.check, e.lockTargets, e.resolution.outcomes.success.nativeEffects[0].label, e.resolution.outcomes.criticalFailure.damage.formulas], [{ roll: "skill", statistic: "crafting", against: { dc: "fixed", value: 18 } }, true, "Yobnobby Overdrive", [{ formula: "3[fire]" }]]);
    const c = make("Cackling Coven", "free", "<p><strong>Trigger</strong> Kepgeda's turn begins</p>\n<p><strong>Requirements</strong> Kepgeda is within 30 feet of her keening cauldron</p>\n<hr />\n<p><strong>Effect</strong> Kepgeda draws on the souls of her dead sisters for a burst of occult power, for a price. Kepgeda takes @Damage[10[mental]] damage, then chooses one:</p>\n<ul>\n<li>Kepgeda Sustains a Spell.</li>\n<li>Kepgeda reduces her Stupefied condition value to 0.</li>\n</ul>");
    assert.deepEqual([c.trigger.event, c.lockTargets, c.requires, c.resolution.outcomes.success.damage.formulas], ["own-turn-start", true, "Kepgeda is within 30 feet of her keening cauldron", [{ formula: "10[mental]" }]]);
});
