export function harvestEligible(actor) {
    return ["animal", "humanoid"].some(t => actor?.traits?.has?.(t) || actor?.system?.traits?.value?.includes(t));
}

export function scopedBomb(plan, actor) {
    const card = structuredClone(plan);
    for (const row of Object.values(card.resolution.outcomes)) for (const note of row.noteEffects ?? []) {
        if (actor.signature) note.rules[0].predicate.push("origin:signature:" + actor.signature);
        else note.rules = [];
    }
    card.notes.push("The further penalty requires this chemist as origin and the crude-bomb roll option. Apply by hand if either is missing.");
    return card;
}

export async function disarmWeapon(plan) {
    const type = await foundry.applications.api.DialogV2.prompt({
        window: { title: "Brutally Disarm" }, rejectClose: false,
        content: '<p>Confirm the weapon is wielded in both hands. Choose its damage type.</p><select name="weapon"><option>slashing</option><option>piercing</option><option>bludgeoning</option></select>',
        ok: { label: "Wielded in both hands", callback: (_, button) => button.form.elements.weapon.value }
    });
    if (!["slashing", "piercing", "bludgeoning"].includes(type)) return null;
    const chosen = structuredClone(plan);
    for (const key of ["success", "criticalSuccess"]) chosen.resolution.outcomes[key].damage = {
        mode: "formulas", formulas: [{ formula: plan.brutalDisarm + "[" + type + "]" }], rollScope: "outcome"
    };
    return chosen;
}

export async function snagCheck(plan) {
    const cloth = await foundry.applications.api.DialogV2.confirm({
        window: { title: "Sartorial Snag" }, rejectClose: false,
        content: "<p>Is the creature wearing at least a cloak, sash, tabard or similar amount of visible cloth?</p>"
    });
    const chosen = structuredClone(plan);
    if (!cloth) chosen.resolution.check.bonus = { value: plan.snagPenalty, type: "circumstance" };
    chosen.notes.push(cloth ? "Enough visible cloth." : "Too little visible cloth. The check takes a −2 circumstance penalty.");
    return chosen;
}
