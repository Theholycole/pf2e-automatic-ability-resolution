// (2026-12-20, the 200-row follow-up audit, batch A part 1) Dirty Fighting, Slow Blink, Distraction; a critical success's immunity.
import test from "node:test";
import assert from "node:assert/strict";
import { compileAbility } from "../src/compiler/index.js";

const make = (name, html, actions = 1) => compileAbility({ type: "action", name, system: { slug: null, actionType: { value: "action" }, actions: { value: actions }, traits: { value: [] }, rules: [], description: { value: html } } }, { actor: { name: "M", items: [] } });
const rows = (p) => Object.fromEntries(Object.entries(p.resolution.outcomes).map(([degree, row]) => [degree, row.effects.map((e) => [e.slug, e.value, e.duration?.value ?? null, e.onlyTraits?.[0] ?? null])]));

test("Dirty Fighting: the PC's Reflex save, Blinded 1 round on a failure, 2 on a critical failure", () => {
    const p = make("Dirty Fighting", "<p>A mercenary throws dirt in an opponent's eyes or performs similar underhanded trick.</p>\n<hr />\n<p><strong>Effect</strong> The opponent must attempt a @Check[reflex|dc:17] save. On a failure, the PC gains the @UUID[Compendium.pf2e.conditionitems.Item.XgEqL1kFApUbl5Z2]{Blinded} condition for one round. On a critical failure, the duration increases to 2 rounds.</p>", 2);
    assert.equal(p.assist, undefined);
    assert.deepEqual(p.recipient, { count: 1, within: null });
    assert.deepEqual(rows(p), { criticalSuccess: [], success: [], failure: [["blinded", null, 1, null]], criticalFailure: [["blinded", null, 2, null]] });
});

test("Slow Blink: Fascinated on any degree but a critical success, which gives a day's immunity; the new save a note", () => {
    const p = make("Slow Blink", "<p>The angoyang lets out a small meow and slowly blinks twice at a single creature. The target must attempt a @Check[will|dc:31] save. On a critical success, the target is unaffected and immune to Slow Blink for 24 hours. Otherwise, the creature is overcome with the urge to pet the angoyang's silken fur, becoming @UUID[Compendium.pf2e.conditionitems.Item.AdPVz7rbaVSRxHFg]{Fascinated}. If the angoyang attacks the creature, the creature can attempt a new save at the beginning of their next turn.</p>");
    assert.deepEqual(rows(p), { criticalSuccess: [], success: [["fascinated", null, null, null]], failure: [["fascinated", null, null, null]], criticalFailure: [["fascinated", null, null, null]] });
    assert.deepEqual([p.trigger.immunity.degrees, p.trigger.immunity.duration], [["criticalSuccess"], { value: 24, unit: "hours" }]);
    assert.match(p.notes.join(" "), /If the angoyang attacks it, it can attempt a new save at the start of its next turn \(from its sheet\), with the results above\./);
    assert.doesNotMatch(p.notes.join(" "), /success ends/);
    assert.deepEqual(p.recipient, { count: 1, within: null });
});

test("Distraction: humanoids' and animals' own results, each only on that trait; living creatures in its space", () => {
    const p = make("Distraction", "<p>Any living creature within the area of a frog swarm must attempt a @Check[will|dc:12] save. Humanoids that fail this save are @UUID[Compendium.pf2e.conditionitems.Item.dfCMdR4wnpbYNTix]{Stunned 1} (@UUID[Compendium.pf2e.conditionitems.Item.dfCMdR4wnpbYNTix]{Stunned 2} on a critical failure). Animals are @UUID[Compendium.pf2e.conditionitems.Item.TBSHQspnbcqxsmjL]{Frightened 1} on a successful save, @UUID[Compendium.pf2e.conditionitems.Item.TBSHQspnbcqxsmjL]{Frightened 2} and @UUID[Compendium.pf2e.conditionitems.Item.sDPxOjQ9kx2RZE8D]{Fleeing} on a failure, and @UUID[Compendium.pf2e.conditionitems.Item.TBSHQspnbcqxsmjL]{Frightened 3} and fleeing on a critical failure.</p>", 2);
    assert.deepEqual([p.targeting.inSpace, p.recipient], [true, undefined]);
    assert.deepEqual([p.targeting.target, p.targeting.living, p.resolution.check.statistic, p.resolution.check.against.value], ["each creature in its space", true, "will", 12]);
    assert.deepEqual(rows(p), {
        criticalSuccess: [],
        success: [["frightened", 1, null, "animal"]],
        failure: [["stunned", 1, null, "humanoid"], ["frightened", 2, null, "animal"], ["fleeing", null, null, "animal"]],
        criticalFailure: [["stunned", 2, null, "humanoid"], ["frightened", 3, null, "animal"], ["fleeing", null, null, "animal"]]
    });
});

test("'On a critical success, … temporarily immune': that degree's alone", () => {
    const p = make("Seed of Doubt", "<p>The garrholdion plants doubt in one creature within 30 feet, which must attempt a @Check[will|dc:30] save or become @UUID[Compendium.pf2e.conditionitems.Item.TBSHQspnbcqxsmjL]{Frightened 1}. On a critical success, the target becomes temporarily immune to seed of doubt for 24 hours.</p>");
    assert.deepEqual(p.trigger.immunity?.degrees, ["criticalSuccess"]);
});

test("Searching Gaze: an aura for opponents only (foes), what it learns a note for the GM", () => {
    const p = compileAbility({ type: "action", name: "Searching Gaze", system: { slug: null, actionType: { value: "passive" }, actions: { value: null }, traits: { value: ["aura", "mental"] }, rules: [], description: { value: "<p>30 feet. When an opponent ends its turn in the aura, it must attempt a @Check[will|dc:36|options:inflicts:frightened] save or it becomes @UUID[Compendium.pf2e.conditionitems.Item.TBSHQspnbcqxsmjL]{Frightened 1} (@UUID[Compendium.pf2e.conditionitems.Item.TBSHQspnbcqxsmjL]{Frightened 2} on a critical failure), and the grand inquisitor learns its surface thoughts (and underlying motive on a critical failure).</p>" } } }, { actor: { name: "Grand Inquisitor", items: [] } });
    assert.deepEqual([p.trigger.event, p.targeting.foes, p.targeting.area], ["aura", true, { type: "emanation", value: 30 }]);
    assert.match(p.notes.join(" "), /surface thoughts.*underlying motive on a critical failure: the GM tells it/);
});

test("Voltaic Surge: on a fist critical hit, the electricity whatever the save; a failed Reflex save adds Clumsy 2 for 1 round", () => {
    const html = (die, dc) => `<p><strong>Trigger</strong> The technic zombie critically hits a creature with a fist Strike</p>\n<hr />\n<p><strong>Effect</strong> The Technic zombie releases a jolt of electricity through its fist, dealing @Damage[${die}[electricity]] damage to the target. Additionally, the target becomes @UUID[Compendium.pf2e.conditionitems.Item.i3OJZU2nk64Df3xm]{Clumsy 2} for 1 round (@Check[reflex|dc:${dc}|traits:damaging-effect] negates)</p>\n<p><strong>Frequency</strong> once per minute</p>`;
    for (const [die, dc] of [["1d8", 15], ["2d6", 18]]) {
        const p = compileAbility({ type: "action", name: "Voltaic Surge", system: { slug: null, actionType: { value: "reaction" }, actions: { value: null }, traits: { value: ["electricity"] }, frequency: { max: 1, per: "PT1M" }, rules: [], description: { value: html(die, dc) } } }, { actor: { name: "Technic Zombie", items: [] } });
        assert.deepEqual([p.trigger.event, p.trigger.on, p.trigger.strike, p.resolution.check.statistic, p.resolution.check.against.value, p.resolution.sharedDamage.components[0].formula], ["own-strike", ["criticalSuccess"], "fist", "reflex", dc, `${die}[electricity]`]);
        for (const degree of ["criticalSuccess", "success", "failure", "criticalFailure"]) assert.equal(p.resolution.outcomes[degree].damage.multiplier, 1);
        assert.deepEqual(rows(p), { criticalSuccess: [], success: [], failure: [["clumsy", 2, 1, null]], criticalFailure: [["clumsy", 2, 1, null]] });
    }
});
