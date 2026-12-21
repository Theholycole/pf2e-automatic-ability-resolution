// A save belongs to the bearer, not the object. The GM identifies the
// object before play, including unattended objects that have no token.
export function objectReading(item, actor, base, none) {
    const html = item.system?.description?.value ?? "";
    if (!/slurps up a potion|permanently befouls|high spell DC of the ghost|seizes the triggering weapon|non-cold iron metal object/i.test(html)) return null;
    const build = (objectAction, statistic, dc, failure, criticalFailure = failure) => {
        const row = text => ({ ...none(), manualInstructions: [text] });
        const protectedRow = () => row("The object is protected. Leave it unchanged.");
        return { ...base(item), objectAction, lockTargets: true, trigger: { event: "use" },
            targeting: { target: "the bearer", range: null, area: null },
            resolution: { kind: "save", check: { roll: "save", statistic, basic: false, against: { dc: "fixed", value: Number(dc) } },
                sharedDamage: null, outcomes: { success: protectedRow(), criticalSuccess: protectedRow(), failure: row(failure), criticalFailure: row(criticalFailure) } } };
    };
    const drain = html.match(/has no stored potions.*slurps up a potion within its reach.*@Check\[reflex\|dc:(\d+)\] save to protect a potion/is);
    if (drain) return build({ kind: "potion", optional: true }, "reflex", drain[1],
        "The bee stores one dose internally. The GM approves and records the inventory change by hand.");
    const water = html.match(/Once per day.*permanently befouls (\d+) cubic feet of liquid within (\d+) feet.*lower level than the dragon.*@Check\[will\|dc:(\d+)\] save to protect liquids.*doesn't affect liquids in a creature's body/is);
    if (water) return build({ kind: "water", volume: +water[1], range: +water[2], optional: true }, "will", water[3],
        "Permanently befoul the liquid. It cannot be drunk or support water-breathing life. The GM destroys only lower-level liquid magic or alchemical items by hand.");
    const ghost = html.match(/ghost possesses an object of size Large or smaller within (\d+) feet.*ghost's level -(\d+).*bearer can attempt a @Check\[will\|dc:\].*ghost reappears.*\[\[\/gmr (1d4) #Recharge Inhabit Object\]\].*high spell DC of the ghost's level/is);
    if (ghost) {
        // GM Core table 2–11, High DC. Leave a printed numeric DC to its own reader.
        const level = actor?.level ?? actor?.system?.details?.level?.value;
        if (!Number.isInteger(level) || level < -1 || level > 24) return null;
        return build({ kind: "inhabit", range: +ghost[1], below: +ghost[2], recharge: ghost[3], optional: true },
            "will", 16 + Math.floor(4 * Math.max(0, level) / 3),
            "The ghost possesses the animated object. End possession when the ghost leaves or the object is destroyed.");
    }
    const twist = html.match(/fewer than (\d+) weapons sheathed.*hit with a weapon that deals piercing damage.*seizes the triggering weapon.*@Check\[reflex\|dc:(\d+)\].*falls to an adjacent square.*Steep Weapon/is);
    if (twist) return build({ kind: "twist", limit: +twist[1] }, "reflex", twist[2],
        "Disarmed. The GM chooses an adjacent square for the dropped weapon.",
        "The GM sheathes this weapon in the purrodaemon's body as with Steep Weapon.");
    const wood = html.match(/non-cold iron metal object damages.*thrown weapon, ammunition, or other unattended item automatically transforms.*@Check\[fortitude\|dc:(\d+)\].*Dispel Magic.*Hardness and HP.*(-\d+) circumstance penalty to attack rolls.*(-\d+) circumstance penalty to AC/is);
    if (wood) return build({ kind: "wood" }, "fortitude", wood[1],
        "Wood until dispelled. Use wood Hardness and HP. The ta'apundo's resistance applies. Typical circumstance penalties are " + wood[2] + " to weapon attacks or " + wood[3] + " to AC for armor. The GM sets and reverses changes by hand.");
    return null;
}
