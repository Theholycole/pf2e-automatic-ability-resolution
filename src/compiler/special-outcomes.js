// Distinguish a miss from a critical miss, damage taken from a hit,
// and a participant's veto from an ordinary save against an effect.
export function specialOutcome(item, actor, base, none) {
    const text = item.system?.description?.value ?? "";
    if (!/Dream Invasion on the target|infernal tendrils aura|treat all creatures as|under the effect of their Storm Song|sprays bloody spit|prepared arcane spell is transferred|twists the fate/i.test(text)) return null;
    const plan = (special, fields) => ({ builtin: "special-outcome", special, ...fields });
    const card = (statistic, dc, failure, criticalFailure = failure) => ({
        ...base(item), lockTargets: true, targeting: { target: "1 creature", area: null, range: null },
        trigger: { event: "use" }, resolution: { kind: "save", sharedDamage: null,
            check: { roll: "save", statistic, basic: false, against: { dc: "fixed", value: +dc } },
            outcomes: { criticalSuccess: none(), success: none(), failure, criticalFailure } }
    });
    const damage = (...formulas) => ({ ...none(), damage: { mode: "formulas", formulas: formulas.map(formula => ({formula})), rollScope: "outcome" } });
    const round = { mode: "fixed", value: 1, unit: "rounds", expiry: "turn-start", anchor: "source-turn" };
    const dream = text.match(/Dream Invasion on the target.*melee dagger Strike.*additional @Damage\[(\d+d\d+\[mental\])\] if he hits.*Failure.*@Damage\[(\d+d\d+\[mental\])\]/is);
    if (dream) return { builtin: "strike-activity", nightmare: true, actions: 2, strike: "Dagger", strikeRanged: false,
        bound: true, bindTarget: true, recipient: { count: 1 }, onHit: { damage: [dream[1]], missDamage: [dream[2]], conditions: [] } };
    const mist = text.match(/once per round.*drink of blood in the last 2 rounds.*sprays bloody spit.*within (\d+) feet.*@Damage\[(\d+d\d+\[poison\])\].*fortitude\|dc:(\d+).*Blinded.*1 round.*critical failure.*@Damage\[(\d+d\d+\[persistent,poison\])\]/is);
    if (mist) return plan("mist", { recipient: { count: 1, within: +mist[1] },
        card: { ...card("fortitude", mist[3], damage(mist[2]), damage(mist[2],mist[4])), showNotes: true,
            notes: ["Also resolve the separately printed blinded for 1 round by hand. No additional save is printed."] } });
    const dark = text.match(/next time .*deals damage with a (dagger|shortsword) Strike.*fortitude\|dc:(\d+)\|traits:damaging-effect.*@Damage\[(\d+d\d+\[poison\])\].*treat all creatures as .*Concealed.*for 1 round/is);
    if (dark) {
        const failed = { ...damage(dark[3]), noteEffects: [{ label: "Darkened vision", duration: round,
            text: "Treat all creatures as concealed. Apply concealment only to this creature's perception." }] };
        return plan("dark", { weapon: dark[1], card: { ...card("fortitude", dark[2], failed), saveOptions: ["item:trait:damaging-effect"] } });
    }
    const borrow = text.match(/two different creatures in his infernal tendrils aura.*devil or himself.*loses (\d+) HP.*negate the transfer.*fortitude\|dc:(\d+)/is);
    if (borrow) {
        const aura = actor?.items?.find?.(i=>i.name === "Infernal Tendrils")?.system?.description?.value?.match(/(\d+) feet/i);
        if (aura) return plan("borrow", { amount: +borrow[1], dc: +borrow[2], recipient: { count: 2, within: +aura[1] } });
    }
    const drain = text.match(/adjacent.*Stupefied.*prepared arcane spells.*Immobilized.*Unconscious.*willing.*1st- through (\d+)th-rank.*will\|dc:(\d+).*prepared arcane spell is transferred.*immune.*for (\d+) hours/is);
    if (drain) return plan("absorb", { maxRank: +drain[1], dc: +drain[2], hours: +drain[3], recipient: { count: 1, within: 5 } });
    const drown = text.match(/under the effect of their Storm Song within (\d+) feet.*spell or auditory effect.*@Check\[performance\].*counteract.*gmr (\dd\d+) #Recharge/is);
    if (drown) return plan("melody", { recipient: { count: 1, within: +drown[1] }, formula: drown[2], trigger: { reaction: true, event: "use" } });
    const fate = text.match(/misfortune effect.*Slowed.*Stunned.*twists the fate.*Quickened.*end of her next turn.*Fly, Step, Stride, or Strike.*ill omen.*will\|dc:(\d+)/is);
    if (fate) {
        const omen = once => ({ ...none(), noteEffects: [{ label: "Ill Omen", duration: round, once,
            text: once ? "Roll twice and take the worse on the first attack roll or skill check." : "Roll twice and take the worse on every attack roll and skill check.",
            rules: [{ key: "RollTwice", keep: "lower", selector: ["attack-roll","skill-check"], removeAfterRoll: once }] }] });
        return plan("fate", { trigger: { reaction: true, event: "use" }, card: { ...card("will",fate[1],omen(true),omen(false)),
            traits: ["concentrate","curse","manipulate","misfortune","occult"], showNotes: true, notes: ["Ill Omen from Maintain Fate."] } });
    }
    return null;
}
