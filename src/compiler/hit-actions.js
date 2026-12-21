// The event is a particular Strike at one creature. Never stage the save at
// activation or assume a failed attack hit because a weapon was selected.
export function hitReading(item, actor, { base, none, drinkBlood }) {
    const html = item.system?.description?.value ?? "";
    if (!/unarmed Strike against the triggering creature|dislocates his jaw|unable to use auditory actions|at least Medium sized and that has legs|If the target is frightened|increased their doomed value|stuck to that surface/i.test(html)) return null;
    const activity = (hitAction, strike, extra = {}) => ({
        builtin: "strike-activity", hitAction, strike, actions: item.system.actions?.value ?? 1, bound: true, bindTarget: true,
        recipient: { count: 1 }, strikeRanged: false, onHit: { conditions: [], damage: [] }, ...extra
    });
    const save = (dc, failure, criticalFailure = failure, extra = {}) => ({
        ...base(item), lockTargets: true, targeting: { target: "the creature hit", range: null, area: null },
        trigger: { event: "use" }, resolution: { kind: "save", sharedDamage: null,
            check: { roll: "save", statistic: "fortitude", basic: false, against: { dc: "fixed", value: +dc } },
            outcomes: { criticalSuccess: none(), success: none(), failure, criticalFailure } }, ...extra
    });
    const condition = (slug, value, duration = null) => ({ ...none(), effects: [{ kind: "condition", slug, value, duration }] });
    const punish = html.match(/within .*?reach fails an attack roll, saving throw, or skill check.*unarmed Strike against the triggering creature.*@Check\[fortitude\|dc:(\d+)\|options:inflicts:enfeebled\].*?\{Enfeebled (\d+)\} until the end of its next turn.*?\{Enfeebled (\d+)\} on a critical failure/is);
    if (punish) {
        const weakened = n => condition("enfeebled", +n, { mode: "fixed", value: 1, unit: "rounds", expiry: "turn-end", anchor: "target-turn" });
        return activity("punish", null, { trigger: { event: "failed-roll", reaction: true },
            onHit: { save: save(punish[1], weakened(punish[2]), weakened(punish[3]), { saveOptions: ["inflicts:enfeebled"] }) } });
    }
    const gulp = html.match(/dislocates his jaw.*attempts a fangs Strike.*additional @Damage\[(\d+d\d+)\[piercing\]\].*Drink Blood if he .*action remaining.*\+(\d+) circumstance bonus on his Athletics/is);
    if (gulp) {
        const blood = [...(actor?.items ?? [])].find(i => i.type === "action" && i.name === "Drink Blood");
        return activity("gulp", "fangs", { dice: gulp[1], blood: blood && drinkBlood(blood) || null, bonus: +gulp[2] });
    }
    const silence = html.match(/makes a longsword Strike.*@Check\[fortitude\|dc:(\d+)\].*unable to use auditory actions for (\d+) round.*subtle spells.*magical words.*critical failure.*instead (\d+) minute.*immune to this ability for (\d+) minutes/is);
    if (silence) {
        const text = "No auditory actions or spells except subtle spells and those that need no magical words.";
        const quiet = (value, unit) => ({ ...none(), noteEffects: [{ label: "Silenced", text, duration: { mode: "fixed", value: +value, unit, expiry: "turn-start" } }] });
        return activity("silence", "longsword", { onHit: { save: save(silence[1], quiet(silence[2], "rounds"), quiet(silence[3], "minutes"),
            { showNotes: true, notes: [text], trigger: { event: "use", immunity: { against: "source", duration: { value: +silence[4], unit: "minutes" } } } }) } });
    }
    const smash = html.match(/attempts a warhammer Strike.*at least Medium sized and that has legs.*\+(\d+) circumstance bonus.*extra (\d+d\d+).*@Check\[fortitude\|dc:(\d+)\].*Speed reduced by 10 feet for 1 minute.*@UUID\[([^\]]+)\]\{Effect: Smash Kneecaps\}/is);
    if (smash) return activity("smash", "warhammer", { bonus: +smash[1], dice: smash[2],
        onHit: { save: save(smash[3], { ...none(), nativeEffects: [{ uuid: smash[4], label: "Smash Kneecaps" }] }) } });
    const shot = html.match(/makes a ranged Strike.*additional @Damage\[2d8\[piercing\]\] damage on a hit\. If the target is frightened, it also takes @Damage\[2d6\[bleed\]\]/i);
    if (shot) {
        const rules = item.system.rules ?? [];
        const option = rules.find(r => r.key === "RollOption" && r.toggleable && r.domain === "damage");
        const dice = rules.filter(r => r.key === "DamageDice" && [r.selector].flat().join() === "ranged-strike-damage" && r.predicate?.includes(option?.option) && r.diceNumber === 2);
        if (option && dice.length === 2 && dice.some(r => r.damageType === "piercing" && r.dieSize === "d8" && r.predicate.length === 1) &&
            dice.some(r => r.damageType === "bleed" && r.dieSize === "d6" && r.predicate.length === 2 && r.predicate.includes("target:condition:frightened")))
            return activity("torment", "ranged", { strikeRanged: true, hitToggle: { domain: option.domain, option: option.option } });
    }
    const execute = html.match(/targets a .*?\{Paralyzed\} creature with a blade melee Strike.*successful hit is automatically a critical hit.*@Check\[fortitude\|dc:(\d+)\].*\{Doomed 1\}.*increased their doomed value by 1/is);
    if (execute) return activity("execute", "blade", { onHit: { save: save(execute[1], condition("doomed", 1), undefined, { increment: "doomed" }) } });
    const pin = html.match(/ranged Strike with their javelin, dealing @Damage\[\((\d+d\d+\+\d+)\)\[piercing\]\].*adjacent to a solid surface.*\{Immobilized\}.*escape dc=(\d+).*incorporeal.*liquid.*escape without effort/is);
    if (pin) {
        const stuck = condition("immobilized", null, { mode: "until-escape", escape: { dc: +pin[2] } });
        return activity("pin", "javelin", { strikeRanged: true, dice: pin[1],
            onHit: { save: { ...base(item), lockTargets: true, targeting: { target: "the creature hit", area: null, range: null },
                trigger: { event: "use" }, resolution: { kind: "check", check: { roll: "automatic", statistic: "automatic" }, sharedDamage: null,
                    outcomes: { success: stuck, criticalSuccess: stuck, failure: none(), criticalFailure: none() } } } } });
    }
    return null;
}
