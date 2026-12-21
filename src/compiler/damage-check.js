// These riders depend on damage taken, not the Strike's degree alone.
// Let the ordinary series watcher handle resistance, missing evidence and expiry.
export function damageCheckReading(item, base, none, basicActions) {
    const html = item.system?.description?.value ?? "";
    if (!/noxious substances|tears at the victim|guard makes a Strike with their scythe|pulverize bone|two-handed weapon in both hands|large portion of flesh|threaded needles/i.test(html)) return null;
    const condition = (slug, value, duration = null) => ({ kind: "condition", slug, value, duration });
    const row = (...effects) => ({ ...none(), effects });
    const damage = formula => ({ mode: "formulas", formulas: [{ formula }], rollScope: "outcome" });
    const bleed = (dice, ...effects) => ({ ...row(...effects), damage: damage(dice + "[persistent,bleed]") });
    const card = (check, outcomes, extra = {}) => ({
        ...base(item), targeting: { target: "1 creature", range: null, area: null }, lockTargets: true, recipient: { count: 1 },
        trigger: { event: "use" }, showNotes: true, notes: [],
        resolution: { kind: check.roll === "save" ? "save" : "check", check, sharedDamage: null,
            outcomes: { criticalSuccess: none(), success: none(), failure: none(), criticalFailure: none(), ...outcomes } },
        ...extra
    });
    const fort = dc => ({ roll: "save", statistic: "fortitude", basic: false, against: { dc: "fixed", value: +dc } });
    const automatic = success => card({ roll: "automatic", statistic: "automatic" }, { success });
    const activity = (damageStrike, strike, plan, notes) => ({
        builtin: "strike-activity", actions: item.system.actions?.value ?? 1, bound: true, bindTarget: true,
        recipient: { count: 1 }, damageStrike, strike, strikeRanged: damageStrike === "bomb", notes,
        series: { count: 1, target: "any", perVictim: { gate: "damaged", plan } }
    });
    const dirty = html.match(/noxious substances.*ranged Strike.*hits and deals damage.*@Check\[fortitude\|dc:(\d+)\].*Stupefied (\d+).*?(\dd\d+) #rounds.*Stupefied (\d+).*next (\d+) hours.*?-(\d+) circumstance penalty \(-(\d+) on a critical failure\).*same chemist's Crude Bombs/is);
    if (dirty) {
        const affected = (value, penalty) => ({
            ...row(condition("stupefied", +value, { mode: "fixed", valueRoll: dirty[3], unit: "rounds", expiry: "turn-start" })),
            noteEffects: [{ label: "Crude Bombs", text: "-" + penalty + " circumstance to Fortitude against this chemist's Crude Bombs.",
                duration: { mode: "fixed", value: +dirty[5], unit: "hours" },
                rules: [{ key: "FlatModifier", selector: "fortitude", value: -penalty, type: "circumstance", predicate: ["crude-bomb"] }] }]
        });
        return activity("bomb", "bomb", card(fort(dirty[1]), { failure: affected(dirty[2], dirty[6]), criticalFailure: affected(dirty[4], dirty[7]) },
            { dirtyBomb: true }), ["Use a ranged bomb Strike against the chosen creature. Only the direct hit counts."]);
    }
    const wound = html.match(/deals damage with a melee Strike.*tears at the victim.*@Damage\[(\dd\d+)\[bleed\]\].*Sickened (\d+).*Sickened (\d+).*failed @Check\[fortitude\|dc:(\d+)\]/is);
    if (wound) {
        const pain = n => bleed(wound[1], condition("sickened", +n));
        return card(fort(wound[4]), { criticalSuccess: pain(wound[2]), success: pain(wound[2]), failure: pain(wound[3]), criticalFailure: pain(wound[3]) },
            { trigger: { event: "melee-damaged", reaction: true }, painfulWound: true });
    }
    const wicked = html.match(/guard makes a Strike with their scythe\. A creature damaged by this attack takes @Damage\[(\dd\d+)\[bleed\]\].*Doomed (\d+)/i);
    if (wicked) return activity("wicked", "Scythe", automatic(bleed(wicked[1], condition("doomed", +wicked[2]))), ["Make a melee scythe Strike."]);
    const fracture = html.match(/pulverize bone.*half as much Hardness.*two extra dice of weapon damage.*skeleton that takes damage.*@Check\[fortitude\|dc:(\d+)\].*Clumsy (\d+).*Clumsy (\d+)/is);
    if (fracture) return activity("fracture", "Tail", card(fort(fracture[1]), {
        failure: row(condition("clumsy", +fracture[2])), criticalFailure: row(condition("clumsy", +fracture[3]))
    }), ["Make a tail Strike. Add two extra weapon dice to its damage roll before applying it. Only skeleton-bearing creatures save.",
        "Against objects halve Hardness unless it exceeds the attacker's level."]);
    const harvest = html.match(/mandibles Strike against an animal or humanoid.*Strike deals damage.*large portion of flesh.*@Damage\[(\dd\d+)\[bleed\]\]/is);
    if (harvest) return activity("harvest", "Mandibles", automatic(bleed(harvest[1])), ["Make a mandibles Strike. Leave the Harvest Flesh switch off."]);

    const brutal = html.match(/two-handed weapon in both hands.*act disarm.*within reach.*success or critical success.*@Damage\[(\d+)\[untyped\]\].*failure to Disarm, he gets a success/is);
    if (brutal && basicActions?.disarm?.resolution) {
        const { check, outcomes } = structuredClone(basicActions.disarm.resolution);
        return card(check, outcomes, { brutalDisarm: +brutal[1], notes: ["Disarm with the two-handed weapon. A failure becomes a success."] });
    }
    const snag = html.match(/threaded needles.*@Check\[Tailoring Lore\].*AC.*[–-](\d+) circumstance penalty.*disrupts the action.*@UUID\[([^\]]+)\]\{Clumsy 1\}.*[–-](\d+)-foot circumstance penalty.*Interact action.*Off-Guard/is);
    if (snag) {
        const turn = anchor => ({ mode: "fixed", unit: "rounds", value: 1, expiry: "turn-start", anchor });
        const threads = { ...none(), noteEffects: [{ label: "Entangled clothing", text: "Any creature within reach can Interact to end this effect.",
            duration: turn("target-turn"), rules: [
                { key: "GrantItem", uuid: snag[2], inMemoryOnly: true },
                { key: "FlatModifier", selector: "all-speeds", type: "circumstance", value: -snag[3] }
            ] }] };
        return card({ roll: "skill", statistic: "tailoring-lore", against: { dc: "target", statistic: "ac" } },
            { success: threads, criticalSuccess: structuredClone(threads), criticalFailure: row({ ...condition("off-guard", null, turn("source-turn")), recipient: "self" }) },
            { snagPenalty: -snag[1], trigger: { event: "sartorial", reaction: true },
                notes: ["On a critical success disrupt the triggering action. Any creature within reach can Interact to remove the entangled clothing effect."] });
    }
    return null;
}
