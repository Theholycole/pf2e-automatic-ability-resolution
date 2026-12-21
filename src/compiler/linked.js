// Queue B. Read both halves of a dependency before claiming either.
export function linkedReading(item, base, none) {
    const text = item.system?.description?.value ?? "";
    if (!/until the persistent damage ends|shadow remains transformed|sustained in this way|swings the grabbed creature/i.test(text)) return null;
    const card = (kind, check, outcomes, extra = {}) => ({
        ...base(item), targeting: { target: "1 creature", area: null, range: null },
        lockTargets: true, showNotes: true, trigger: { event: "use" },
        resolution: { kind, check, sharedDamage: null, outcomes: { success: none(), criticalSuccess: none(), failure: none(), criticalFailure: none(), ...outcomes } },
        ...extra
    });
    const damage = formula => ({ ...none(), damage: { mode: "formulas", formulas: [{ formula }], rollScope: "target" } });
    const fixed = (statistic, dc) => ({ roll: statistic === "flat" ? "flat" : "save", statistic, basic: false, against: { dc: "fixed", value: +dc } });
    const qi = text.match(/attempts an unarmed Strike against a living creature\. On a hit, the creature takes @Damage\[(\d+d\d+)\[persistent,void\]\] damage and is @UUID\[([^\]]+)\]\{Enfeebled (\d+)\} until the persistent damage ends/i);
    if (qi) return {
        ...base(item), builtin: "strike-activity", bound: true, strikes: ["unarmed"], actions: 2,
        linkedQi: { uuid: qi[2], value: +qi[3] }, onHit: { damage: [qi[1] + "[persistent,void]"] },
        notes: ["Make an unarmed Strike against a living creature. Leave the sheet's Disrupt Qi switch off. This card supplies the persistent damage and its linked Enfeebled condition."]
    };
    const mimic = text.match(/target must be casting a shadow.*Flies, going no higher than (\d+) feet.*@Check\[will\|dc:(\d+)\].*gains a \+(\d+) status bonus to attack and damage rolls against that creature.*successfully Strikes that creature.*@Check\[will\|dc:(\d+)\].*\{Frightened 1\}.*increase its frightened condition by 1.*shadow remains transformed for (\d+) hour.*until the peryton Mimics a Shadow again/is);
    if (mimic) {
        const fail = label => ({ ...none(), noteEffects: [{ label, text: label }] });
        const fear = fail("Increase frightened by 1");
        const hit = card("save", { ...fixed("will", mimic[4]), traits: ["emotion", "fear"] }, { failure: fear, criticalFailure: fear },
            { shadowFear: true, saveOptions: ["inflicts:frightened"], notes: ["On failure increase frightened by 1, starting at 1."] });
        const mark = fail("Mimic Shadow");
        return card("save", fixed("will", mimic[2]), { failure: mark, criticalFailure: mark }, {
            shadow: { hours: +mimic[5], bonus: +mimic[3], hit }, recipient: { count: 1 },
            gateRequires: true, requires: "The target casts a shadow and the peryton Flies no higher than " + mimic[1] + " feet over it",
            notes: ["Replaces the previous shadow even on a successful save. Keep the broad sheet switch off."]
        });
    }
    const illusion = text.match(/sustains an .*\{Illusory Creature\}.*hit by an attack or fails a save.*takes @Damage\[(\d+d\d+)\[mental\]\] damage and must attempt a @Check\[flat\|dc:(\d+)\]. On a failure, .*spell ends.*up to (\d+) hours/is);
    if (illusion) {
        const cost = damage(illusion[1] + "[mental]");
        const end = { ...cost, manualInstructions: ["End the sustained Illusory Creature spell."] };
        return card("check", fixed("flat", illusion[2]), { success: cost, criticalSuccess: cost, failure: end, criticalFailure: end }, {
            illusionCost: true, targeting: { target: "self", area: null, range: null }, gateRequires: true,
            requires: "The Illusory Creature sustained with this ability was hit or failed a save. Decline on a routine Sustain",
            notes: ["Sustain up to " + illusion[3] + " hours. Take mental damage regardless of the check. End the illusion on failure."]
        });
    }
    const body = text.match(/swings the grabbed creature as a weapon\. This Strike has a \+(\d+) attack modifier and deals @Damage\[\((\d+d\d+\+\d+)\)\[bludgeoning\]\] damage\. The Strike is magical and has a reach of (\d+) feet\. On a hit, the grabbed creature takes half the damage dealt to the target/i);
    if (body) return card("check", { roll: "skill", statistic: "attack", modifier: +body[1], against: { dc: "target", statistic: "ac" } },
        { success: damage("(" + body[2] + ")[bludgeoning]"), criticalSuccess: damage("2*(" + body[2] + ")[bludgeoning]") }, {
            bodyStrike: true, damageOptions: ["item:magical"], recipient: { count: 1, within: +body[3] },
            notes: ["The grabbed creature takes half the damage actually dealt, rounded down. Account for the multiple attack penalty when rolling."]
        });
    return null;
}
