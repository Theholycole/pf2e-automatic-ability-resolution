// (2026-12-20, saves audit "Position" family part 3) Transpose, Ravenous Winds: the save, the move the GM's; Infernal Detonations: its damage on the
// patch; Ripping Grab: two ways, Grabbed until the end of its next turn.
import test from "node:test";
import assert from "node:assert/strict";

const { compileAbility } = await import("../src/compiler/index.js");
const play = (name, html, type = "action", pack = "pfs-season-1-bestiary") => {
    const actor = { name: "M", items: [] };
    return compileAbility({ type: "action", name, system: { slug: null, actionType: { value: type }, actions: { value: type === "action" ? 1 : null }, traits: { value: [] }, description: { value: html }, rules: [] }, actor }, { actor, pack });
};
const rows = (plan) => ["criticalSuccess", "success", "failure", "criticalFailure"].map((degree) => plan.resolution.outcomes[degree]);

test("Transpose and Ravenous Winds: the save, the move a GM note on a failure", () => {
    const t = play("Transpose", "<p>The amalgamite chooses up to two destabilized creatures it can see within 50 feet and swaps their positions, or moves one such creature to an unoccupied space it can see within range. If the amalgamite chooses two creatures, it can choose itself as a target, but both targets must be the same size. An unwilling creature can attempt a @Check[will|dc:33] save. If either target succeeds at this saving throw, both are unaffected.</p>", "action", "hells-destiny-bestiary");
    assert.deepEqual([t.targeting.target, t.targeting.range, t.resolution.check.statistic, rows(t).map((row) => (row.manualInstructions ?? []).length)], ["up to 2 creatures", "50 feet", "will", [0, 0, 0, 0]]);
    assert.deepEqual([t.targetLimits, t.groupResult.anySuccess], [{ min: 1, max: 2, within: 50, pairSameSize: true, selfInPairOnly: true, askWilling: true }, "A target succeeded — neither moves."]);
    const w = play("Ravenous Winds", "<p>The gale frenzy combines its powers over the wind to draw prey closer. Each segment of the troop selects a different target within 20 feet; a targeted creature must succeed at a @Check[fortitude|dc:28] save or be pulled adjacent to that segment of the troop. If a target was pulled off the ground and cannot fly, it then falls as normal.</p>", "action", "myth-speaker-bestiary");
    assert.deepEqual([w.targeting.target, w.resolution.check.against.value], ["1 creature per segment", 28]);
    assert.match(w.confirmTargets, /within 20 feet/);
});

test("Infernal Detonations: the damage on the creatures on the patch; Ripping Grab: ripped free or grab only", () => {
    const d = play("Infernal Detonations", "<p><strong>Trigger</strong> A creature Nashaxian can see steps on one of the 10-foot-by-10-foot patches of flame in the throne room hallway</p>\n<hr />\n<p><strong>Effect</strong> The creature and any other creatures above that patch take @Damage[(1d6+2)[fire]] damage.</p>", "reaction");
    assert.deepEqual([d.resolution.check.roll, d.resolution.outcomes.success.damage.formulas], ["automatic", [{ formula: "(1d6+2)[fire]" }]]);
    const r = play("Ripping Grab", "<p><strong>Requirements</strong> The wyvern's last action was a success with a barbed tongue Strike, or it has a creature @UUID[Compendium.pf2e.conditionitems.Item.kWc1fhmv9LBiTuei]{Grabbed} using this action.</p>\n<hr />\n<p><strong>Effect</strong> If the target was @UUID[Compendium.pf2e.conditionitems.Item.eIcWbB5o3pP6OIMe]{Immobilized} by Pin to the Sky, the wyvern first painfully rips it free of the effect, dealing @Damage[4d12[piercing]] damage. Regardless of whether or not the target was previously immobilized, the wyvern Grabs the target until the end of the monster's next turn. The wyvern can't use its tongue to Strike creatures until the Grab ends. Using Ripping Grab extends the duration of the monster's Grab until the end of its next turn for all creatures grabbed by it. A grabbed creature can use the @UUID[Compendium.pf2e.actionspf2e.Item.SkZAQRkLLkmBQNB9]{Escape} action to get out of the grab, and the Grab ends for a grabbed creature if the barbtongued wyvern moves away from it.</p>", "action", "kingmaker-bestiary");
    assert.equal(r.renewOwn, true);
    assert.deepEqual([r.hitOrHeld, r.pinned.effect, r.resolution.outcomes.success.damage.mode, r.resolution.outcomes.success.effects[0].duration.anchor], [{ strike: "barbed tongue" }, "Pin to the Sky", "none", "source-turn"]);
    assert.deepEqual(r.pinned.plan.resolution.outcomes.success.damage.formulas, [{ formula: "4d12[piercing]" }]);
});
