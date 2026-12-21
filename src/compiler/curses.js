// The initial Will save and later events are separate. Only a failed save
// leaves a handle for the GM's later checks on this card.
export function curseReading(item, base, none) {
    const html = item.system?.description?.value ?? "";
    if (!/grave curse equal to|corrupted objects|hatefully uttered curse|fragment of embittered/i.test(html)) return null;
    const save = html.match(/within (\d+) feet.*?@Check\[will\|dc:(\d+)\]/is);
    if (!save) return null;
    const dc = Number(save[2]);
    const read = (kind, text, extra = {}, recipient = {}, against = "source") => {
        const immunity = against ? { against, duration: { value: 24, unit: "hours" } } : null;
        const note = { label: kind === "fragment" ? "Soul fragment" : "Curse", text };
        if (kind === "fragment") note.duration = { mode: "fixed", unit: "hours", value: extra.hours };
        const failed = () => ({ ...none(), noteEffects: [note] });
        return { ...base(item), curse: { kind, ...extra }, lockTargets: true,
            recipient: { count: 1, within: Number(save[1]), ...recipient },
            targeting: { target: "1 creature", area: null, range: save[1] + " feet" },
            trigger: { event: "use", ...(immunity ? { immunity } : {}) },
            showNotes: true, notes: [text, ...(immunity ? [against === "all" ? "Immune to this curse from all herecites for one day after the attempt." : "Immune to this source's curse for 24 hours after the attempt."] : [])],
            resolution: { kind: "save", sharedDamage: null,
                check: { roll: "save", statistic: "will", basic: false, against: { dc: "fixed", value: dc } },
                outcomes: { criticalSuccess: none(), success: none(), failure: failed(), criticalFailure: failed() } } };
    };
    const grave = html.match(/grave curse equal to the hag's level.*hag chooses to end it or is slain.*immune.*24 hours.*Every night.*@Check\[flat\|dc:(\d+)\].*graveyard.*same flat check/is);
    if (grave) return read("grave", "On failure, check each night and on entering a burial site. The undead are the hag's level. End when the hag releases the curse or dies. The hag's specific rule overrides the generic return of stolen goods.", { flat: +grave[1] });
    const idols = html.match(/herecite curses an enemy.*religious significance.*\{Stup(?:i|e)fied (\d+)\}.*remove curse spell or by an atone ritual.*immune to herecites'.*1 day/is);
    if (idols) return read("idols", "Corrupted religious objects still work. Update possession when the victim gains or discards them. Remove Curse or Atone can lift the curse.", { value: +idols[1] }, { enemy: true }, "all");
    const cat = html.match(/once per round.*fewer than (\d+) Hit Points.*hatefully uttered curse.*she can see.*attack roll or saving throw.*lower result.*immune for 24 hours.*@Check\[will\|dc:(\d+)\].*once per hour.*@UUID\[([^\]]+)\]\{Effect: Black Cat Curse\}/is);
    if (cat && +cat[2] === dc) return read("cat", "On failure, roll attacks and saves twice and keep the lower result. One new Will save per hour can end the curse.", { below: +cat[1], effect: cat[3], once: true });
    const fragment = html.match(/once per round.*chooses a living creature.*fragment of embittered.*providing flanking.*DC (\d+) counteract check \(level (\d+)\).*fades after (\d+) hours/is);
    if (fragment) return read("fragment", "The victim cannot provide flanking. When an ally casts an ally-only spell on it, check whether the spell takes effect.", { counteract: +fragment[1], level: +fragment[2], hours: +fragment[3], once: true }, { living: true }, null);
    return null;
}
