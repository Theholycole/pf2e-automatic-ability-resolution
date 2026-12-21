// A prior Strike supplies the victim. Never ask the GM to pick a fresh one.
export function previousReading(item, base, none) {
    const text = item.system?.description?.value ?? "";
    if (!/successful thorn spike Strike|jaws Strike that originates|other than its war razor|Strike using a shove weapon|previous action was a hit against an adjacent creature|damaged a creature with its jaws on its most recent action/i.test(text)) return null;
    const automatic = { roll: "automatic", statistic: "automatic" };
    const card = (previous, check, outcomes, notes) => ({
        ...base(item), previous, lockTargets: true, showNotes: true, notes, trigger: { event: "use" },
        targeting: { target: "the creature struck", area: null, range: null },
        resolution: { kind: check.roll === "save" ? "save" : "check", check, sharedDamage: null, outcomes }
    });
    const bond = text.match(/once per day.*last action was a successful thorn spike Strike that damaged the target.*@Check\[will\|dc:(\d+)\].*on a failure.*until the end of .*next turn.*half damage.*target takes the remainder.*resistances, weaknesses, or other abilities/is);
    if (bond) {
        const bound = { ...none(), noteEffects: [{ label: "Parasitic Bond", text: "Split Hit Point damage until the end of Iverri's next turn." }] };
        return card("bond", { roll:"save", statistic:"will", basic:false, against:{dc:"fixed",value:+bond[1]} },
            { success:none(), criticalSuccess:none(), failure:bound, criticalFailure:bound },
            ["Once per day. On failure, use Split damage here instead of applying damage to Iverri normally. Enter the final amount after her defenses."]);
    }
    const dictum = text.match(/makes a jaws Strike that originates from any living scalescribed creature within (\d+) feet.*reach (\d+) feet and deals an additional @Damage\[(\d+d\d+\[void\])\].*triggers reactions/is);
    if (dictum) return { builtin:"strike-activity", actions:1, strike:"Jaws", strikeRanged:false, bound:true, bindTarget:true,
        recipient:{count:1}, dictum:{range:+dictum[1],reach:+dictum[2]}, onHit:{conditions:[],damage:[dictum[3]]} };

    if (/dealt damage with a melee weapon other than its war razor with their last action.*war razor Strike against the same creature.*@Damage\[1d6\[bleed\]\]/is.test(text)) {
        const rules = item.system.rules ?? [];
        if (!rules.some(r => r.key === "RollOption" && r.domain === "strike-damage" && r.option === "flay" && r.toggleable) ||
            !rules.some(r => r.key === "DamageDice" && [r.selector].flat().join() === "war-razor-damage" && r.predicate?.length === 1 &&
                r.predicate[0] === "flay" && r.diceNumber === 1 && r.dieSize === "d6" && r.damageType === "bleed")) return null;
        return { ...base(item), previous: "flay", builtin: "strike-activity", hitAction: "flay", strike: "war razor", strikeRanged: false,
            bound: true, bindTarget: true, recipient: { count: 1 }, hitToggle: { domain: "strike-damage", option: "flay" } };
    }
    const blow = text.match(/last action was a success with a Strike using a shove weapon.*knocked back (\d+) feet.*@Check\[will\|dc:(\d+)\].*unable to approach within (\d+) feet of the graveknight for (\d+) round.*critical hit.*automatically fails/is);
    if (blow) {
        const push = { ...none(), forcedMovement: { kind: "push", distance: +blow[1], upTo: false, optional: false, direction: "away" } };
        const limit = "Cannot approach within " + blow[3] + " feet of the graveknight.";
        const failed = { ...push, noteEffects: [{ label: "Repulsed", text: limit, duration: { mode: "fixed", unit: "rounds", value: +blow[4], expiry: "turn-start" } }] };
        return card("blow", { roll: "save", statistic: "will", basic: false, against: { dc: "fixed", value: +blow[2] } },
            { success: push, criticalSuccess: push, failure: failed, criticalFailure: failed }, ["The push applies on every result. On failure, " + limit.toLowerCase()]);
    }
    const shroud = text.match(/previous action was a hit against an adjacent creature with its shadow tendril Strike.*into the creature's space.*@Check\[acrobatics\|defense:reflex\].*moves with the target.*@UUID\[([^\]]+)\]\{Off-Guard\} to attacks from the target.*move action on its turn.*Reflex save against the wisp's Acrobatics DC/is);
    if (shroud) {
        const held = { ...none(), noteEffects: [{ label: "Shroud", text: "Attached to the shadow." }] };
        return { ...card("shroud", { roll: "skill", statistic: "acrobatics", against: { dc: "target", statistic: "reflex" } },
            { success: held, criticalSuccess: held, failure: none(), criticalFailure: none() },
            ["The wisp moves with this creature and is off-guard only to its attacks. On its turn it can spend a move action for a Reflex save against the wisp's Acrobatics DC."]),
            offGuard: shroud[1] };
    }
    const tooth = text.match(/damaged a creature with its jaws on its most recent action this turn.*@Damage\[(\d+d\d+\[persistent,bleed\])\].*?@UUID\[([^\]]+)\]\{Drained (\d+)\}.*Neither can be healed.*successful DC (\d+) check to .*administer-first-aid dc=\4.*doesn't automatically end the bleed/is);
    if (tooth) {
        const lodged = { ...none(), damage: { mode: "formulas", formulas: [{ formula: tooth[1] }], rollScope: "target" },
            noteEffects: [{ label: "Embedded tooth", text: "Neither bleed nor drained can be healed while embedded." }] };
        return { ...card("tooth", automatic, { success: lodged, criticalSuccess: lodged, failure: none(), criticalFailure: none() },
            ["While embedded, neither the bleed nor drained can heal. Administer First Aid (Medicine DC " + tooth[4] + ") removes the tooth and its drained only, instead of ending bleeding or stabilizing."]),
            tooth: { uuid: tooth[2], value: +tooth[3], dc: +tooth[4] } };
    }
    return null;
}
