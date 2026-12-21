import { compileAffliction } from "./afflictions.js";

// An exposure opens the poison's own saving throw. The first Reflex roll
// never chooses a stage, even on a critical failure.
export function withPoison(parent, item) {
    const html = item.system?.description?.value ?? "";
    const normalized = html.replace(/(<strong>Saving Throw<\/strong>\s*)DC (\d+) (Fortitude|Reflex|Will)\b/i,
        (_, label, dc, save) => label + "@Check[" + save.toLowerCase() + "|dc:" + dc + "]");
    const poison = compileAffliction({ name: item.name, system: { ...item.system, description: { value: normalized } } }, {})?.resolution;
    if (!poison) return null;
    const handoff = { ...poison.afflictionHandoff, ...(item.uuid ? { uuid: item.uuid } : {}) };
    const follow = { kind: "save", check: { ...poison.check, traits: handoff.traits }, outcomes: poison.outcomes, afflictionHandoff: handoff };
    const outcomes = { ...parent.resolution.outcomes };
    for (const degree of ["failure", "criticalFailure"]) outcomes[degree] = { ...outcomes[degree], followUps: [follow] };
    return { ...parent, resolution: { ...parent.resolution, outcomes }, notes: [...parent.notes,
        "On exposure, roll the separate " + item.name + " save. Only that save determines the poison stage."] };
}

export function exposureReading(item, actor, base, none) {
    const html = item.system?.description?.value ?? "";
    if (!/splashes it at|contract choking death|exposed to marshy snapdrake pollen|already stupefied by infectious devotion/i.test(html)) return null;
    const one = { target: "1 creature", range: null, area: null };
    const save = (exposure, statistic, dc, extra) => ({
        ...base(item), exposure, targeting: one, trigger: { event: "use" }, showNotes: true, notes: [],
        resolution: { kind: "save", check: { roll: "save", statistic, basic: false, against: { dc: "fixed", value: +dc } },
            sharedDamage: null, outcomes: { criticalSuccess: none(), success: none(), failure: none(), criticalFailure: none() } },
        ...extra
    });
    const splash = html.match(/retrieves a poison from her inventory, then splashes it at a creature within (\d+) feet that is currently taking .*\{Persistent Bleed Damage\}.*@Check\[reflex\|dc:(\d+)\] save or be exposed to the poison/is);
    if (splash) return save("splash", "reflex", splash[2], { recipient: { count: 1, within: +splash[1], enemy: true }, lockTargets: true });
    const plague = html.match(/reduced to 0 HP.*Each living creature in a @Template\[type:emanation\|distance:(\d+)\].*?@Check\[fortitude\|dc:(\d+)\] save or contract choking death at stage 1 \(stage 2 on a critical failure\).*first creature to die of this affliction, fully healed/is);
    if (plague) {
        const plan = save("plague", "fortitude", plague[2], {
            targeting: { target: "each living creature", area: { type: "emanation", value: +plague[1] }, range: null, around: true, living: true },
            notes: ["Only the first death caused by this outbreak can restore Ezio. If all are cured, he is permanently destroyed."]
        });
        const name = "Choking Death";
        plan.resolution.afflictionHandoff = { name, dc: +plague[2], statistic: "fortitude", traits: ["disease"], stages: [] };
        plan.resolution.outcomes.failure.affliction = { name, stage: 1 };
        plan.resolution.outcomes.criticalFailure.affliction = { name, stage: 2 };
        return plan;
    }
    const spray = html.match(/blast of pollen in a @Template\[type:cone\|distance:(\d+)\].*?@Check\[reflex\|dc:(\d+)\|options:area-effect\] save or be exposed to (marshy snapdrake pollen).*?again for \[\[\/gmr (1d6) #Recharge Spray Pollen\]\] rounds/is);
    if (spray) {
        const pollen = [...(actor?.items ?? [])].find(other => other.name?.toLowerCase() === spray[3].toLowerCase());
        const plan = save("pollen", "reflex", spray[2], {
            trigger: { event: "use", recharge: { formula: spray[4] } }, saveOptions: ["area-effect"],
            targeting: { target: "creatures in the cone", area: { type: "cone", value: +spray[1] }, range: null },
            notes: ["Target the creatures in the " + spray[1] + "-foot cone."]
        });
        return pollen ? withPoison(plan, pollen) : null;
    }
    const spores = html.match(/once per round.*creature they can see within (\d+) feet.*@Check\[will\|dc:(\d+)\] save against the sporescout's infectious devotion.*already stupefied by infectious devotion.*\{Controlled\}.*until the start of the sporescout's next turn/is);
    if (spores) {
        const aura = [...(actor?.items ?? [])].find(other => other.name === "Infectious Devotion");
        const printed = aura?.system?.description?.value?.match(/@Check\[will\|dc:(\d+)\].*plant or fungus takes a [–−-](\d+) circumstance penalty.*\{Stupefied (\d+)\} for (\d+) minute.*\{Stupefied (\d+)\} on a critical failure/is);
        if (!printed || printed[1] !== spores[2]) return null;
        const plan = save("focus", "will", spores[2], { recipient: { count: 1, within: +spores[1] }, lockTargets: true,
            gateRequires: true, requires: "The sporescout can see the chosen creature", plantPenalty: +printed[2] });
        const stupefy = value => ({ kind: "condition", slug: "stupefied", value: +value,
            duration: { mode: "fixed", unit: "minutes", value: +printed[4], expiry: "turn-start", anchor: "effect-start" } });
        plan.resolution.outcomes.failure.effects = [stupefy(printed[3])];
        plan.resolution.outcomes.criticalFailure.effects = [stupefy(printed[5])];
        return plan;
    }
    return null;
}
