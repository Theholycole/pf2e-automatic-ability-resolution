// The number of checks comes from the text, independent of the number of DCs.
export function sharedReading(item, base, none, basic) {
    const text = item.system?.description?.value ?? "";
    if (!/shockwave blasts out|compares their result against the Will DCs|shakes the ship violently|alignment of stars for her goals/i.test(text)) return null;
    const note = label => ({ ...none(), noteEffects: [{ label, text: label }] });
    const card = (sharedAction, statistic, defense, outcomes, extra) => ({
        ...base(item), sharedAction, lockTargets: true, showNotes: true, trigger: { event: "use" },
        targeting: { target: "chosen creatures", range: null, area: null },
        resolution: { kind: "check", sharedDamage: null,
            check: { roll: "skill", statistic, against: { dc: "target", statistic: defense }, once: true },
            outcomes: { criticalSuccess: outcomes.success, failure: none(), criticalFailure: none(), ...outcomes } },
        ...extra
    });
    const quake = text.match(/previous action was to successfully Strike an enemy with a weapon that dealt bludgeoning damage.*single Athletics check.*Fortitude DC of all enemies within (\d+) feet.*all terrain within the area becomes difficult terrain.*pushes the creature (\d+) feet, knocks it .*?Prone.*?@Damage\[(\d+d\d+\[bludgeoning\])\].*Success.*pushes the creature \2 feet and knocks it prone.*Failure.*pushes the creature \2 feet/is);
    if (quake) {
        const push = { ...none(), forcedMovement: { kind: "push", distance: +quake[2], direction: "away", optional: false, upTo: false } };
        const knock = { ...push, effects: [{ kind: "condition", slug: "prone", value: null, duration: null }] };
        return card("quake", "athletics", "fortitude", { failure: push, success: knock,
            criticalSuccess: { ...knock, damage: { mode: "formulas", formulas: [{ formula: quake[3] }], rollScope: "target" } } },
            { previous: "quake", targeting: { around: true, foes: true, area: { type: "emanation", value: +quake[1] } },
                notes: ["The ground becomes difficult terrain regardless of the results."] });
    }
    const talk = text.match(/@Check\[deception\], @Check\[diplomacy\], @Check\[performance\], or @Check\[society\].*Will DCs of up to four creatures within (\d+) feet.*@UUID\[([^\]]+)\]\{Fascinated\} for 1 round.*Sustain.*by 1 round for up to 1 minute.*fascination ends.*temporarily immune.*for 1 hour/is);
    if (talk) return card("talk", "deception", "will", { success: note("Fascinated for 1 round") }, {
        skills: ["deception", "diplomacy", "performance", "society"], fascinate: talk[2],
        recipient: { count: null, within: +talk[1] }, limit: 4,
        trigger: { event: "use", immunity: { slug: "courteous-causerie", against: "all" } },
        notes: ["Sustain one round at a time, up to a minute. The hour of immunity begins when fascination ends."] });
    if (/standing on the deck of the <em>Unsinkable<\/em>.*shakes the ship violently.*\{Trip\} every foe.*roll one @Check\[athletics\].*each foe's Fortitude DC/is.test(text) && basic?.trip?.resolution)
        return card("deck", "athletics", "fortitude", structuredClone(basic.trip.resolution.outcomes),
            { recipient: { count: null, enemy: true }, notes: ["One Trip check against the Fortitude DC of every foe on the Unsinkable."] });
    const stars = text.match(/creature within (\d+) feet.*@Check\[astrology-lore\|against:will\].*ally.*\+(\d+) circumstance bonus to AC for 1 minute.*enemy.*\+(\d+) circumstance bonus to damage rolls against that enemy for 1 minute.*single action.*concentrate.*@Check\[will\|dc:(\d+)\].*only one creature.*Regardless.*immune to Align the Stars for 1 day/is);
    if (stars) return card("stars", "astrology-lore", "will", { success: note("Align the Stars") },
        { recipient: { count: 1, within: +stars[1] }, stars: { ac: +stars[2], damage: +stars[3], dc: +stars[4] },
            trigger: { event: "use", immunity: { against: "all", duration: { value: 1, unit: "days" } } },
            notes: ["One alignment at a time for 1 minute. Dismiss it or spend a concentrate action as the enemy to attempt the Will save."] });
    return null;
}
