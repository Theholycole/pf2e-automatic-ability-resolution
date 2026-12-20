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
