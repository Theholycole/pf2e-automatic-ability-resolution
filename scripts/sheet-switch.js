const MODULE_ID = "pf2e-automatic-ability-resolution";

// (Follow-up audit C2, Astra's hold 1: Consume Poison's own RollOption "damage:consume-poison" comes on from the bestiary — PF2e's toggle, value
// true — so its extra die applies with or without the module's Effect, and removing the Effect alone doesn't end it. The module never flips a
// GM's switch: it finds the abilities on the creature whose toggle, the same option as one of the Effect's rules, is on — or that option on the
// creature from anything but the module's own Effects — and says so.)
const optionsOf = (rules) => (Array.isArray(rules) ? rules : []).filter((rule) => rule?.key === "RollOption" && rule.option).map((rule) => ({ domain: rule.domain ?? "all", option: rule.option }));
export function switchesOn(actor, rules, { except = null } = {}) {
    const wanted = optionsOf(rules);
    if (!actor || !wanted.length) return [];
    const found = new Set();
    for (const item of actor.items ?? []) {
        if (item?.type === "effect" && item.flags?.[MODULE_ID]) continue;
        for (const rule of item?.system?.rules ?? []) {
            if (rule?.key === "RollOption" && rule.toggleable && rule.value === true && wanted.some((each) => each.option === rule.option && each.domain === (rule.domain ?? "all"))) found.add(item.name);
        }
    }
    const ours = (actor.itemTypes?.effect ?? []).filter((effect) => effect.flags?.[MODULE_ID] && effect.id !== except && optionsOf(effect.system?.rules).length);
    for (const { domain, option } of wanted) {
        const live = actor.rollOptions?.[domain]?.[option];
        if (live && !ours.some((effect) => optionsOf(effect.system?.rules).some((each) => each.option === option && each.domain === domain)) && !found.size) found.add(option);
    }
    return [...found];
}
export const switchWords = (actor, names, what) => `${actor.name}: PF2e's own switch for ${names.join(", ")} is on in its sheet, so ${what} applies with or without the module's effect — switch it off there (the module doesn't change it).`;
