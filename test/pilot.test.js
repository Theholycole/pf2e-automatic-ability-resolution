// (2026-12-20, Astra's saves audit, Pilot rows) Luminous Pattern, Rebuild and Medic! from their installed texts (test/fixtures/multi-save.json).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { compileAbility } from "../src/compiler/index.js";

const texts = JSON.parse(fs.readFileSync(new URL("./fixtures/multi-save.json", import.meta.url)));
const plan = (id) => { const t = texts[id]; return compileAbility({ type: "action", name: t.name, system: { slug: null, actionType: { value: t.type }, actions: { value: t.actions }, traits: { value: t.traits }, description: { value: t.html } } }); };

test("Luminous Pattern: a 20-foot emanation, DC 16 Will negates; dazzled for 1 minute on a failure", () => {
    const p = plan(530);
    assert.deepEqual([p.targeting.area, p.resolution.check.statistic, p.resolution.check.against.value, p.resolution.check.basic], [{ type: "emanation", value: 20 }, "will", 16, false]);
    assert.deepEqual(p.resolution.outcomes.success.effects, []);
    assert.deepEqual(p.resolution.outcomes.failure.effects.map((e) => [e.slug, e.duration.value, e.duration.unit]), [["dazzled", 1, "minutes"]]);
});

test("Rebuild: heals itself 8d6, only once the GM confirms the rubble", () => {
    const p = plan(186);
    assert.deepEqual([p.targeting.target, p.resolution.native.healing.components[0].formula, p.confirmRequires], ["self", "8d6", true]);
    assert.match(p.requires, /rock or rubble/);
});

test("Medic!: an adjacent creature heals 5d8+20; immune for a day only after the healing lands", () => {
    const p = plan(228);
    assert.deepEqual(p.resolution.check, { roll: "automatic" });
    assert.deepEqual(p.resolution.outcomes.success.effects, [{ kind: "heal", formula: "5d8+20" }]);
    assert.deepEqual([p.trigger.immunity.duration, p.trigger.immunity.afterHeal], [{ value: 1, unit: "days" }, true]);
});
