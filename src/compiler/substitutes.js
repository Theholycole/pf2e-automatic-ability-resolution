// Follow-up audit, Substitute, Summon and Death routes (2026-12-20): an attack in place of a Strike, a Strike through something else, a
// creature that comes of the attack or the save, a soul taken or a spirit cast out. Narrow readings of these texts; null otherwise.
//   Tossed Scraps, Bone Missile → a check card at the printed attack modifier, rolled as an attack (attackRoll);
//   Bones of Stone → its hand Strike with PF2e's own switch for the 4d6;
//   Lob Amoeba, Wake the Dead → a card whose degrees spawn the linked creature (spawn);
//   Steal Soul, Feral Corruption → GM-confirmed cards; death, imprisonment and possession stay the GM's to rule.
const plainOf = (html) => String(html ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

export function substituteReading(item, actor, base, none) {
    const html = String(item.system?.description?.value ?? "");
    if (!/fixes her gaze upon a foe within range of her ([\w' -]+?) aura|expends the blood on one claw to paint an illusion|flings the debris|yanks a rib|giant skeletal arm made of jagged stone|flings a @UUID\[[^\]]+\]\{Symbiotic Amoeba\}|animates the dead with a touch|touches a dying creature or a creature that died|casts his spirit into a nearby animal/i.test(html)) return null;
    const text = plainOf(html);
    const card = (kind, check, outcomes, extra = {}) => ({
        ...base(item), targeting: { target: "1 creature", area: null, range: null }, lockTargets: true, showNotes: true, trigger: { event: "use" },
        resolution: { kind, check, sharedDamage: null, outcomes: { criticalSuccess: none(), success: none(), failure: none(), criticalFailure: none(), ...outcomes } },
        notes: [], ...extra
    });
    const damage = (formula, more = {}) => ({ ...none(), damage: { mode: "formulas", formulas: [{ formula }], rollScope: "target" }, ...more });
    const attack = (modifier) => ({ roll: "skill", statistic: "attack", modifier: Number(modifier), against: { dc: "target", statistic: "ac" } });
    const save = (statistic, dc) => ({ roll: "save", statistic, basic: false, against: { dc: "fixed", value: Number(dc) } });
    const strikeOf = (pattern) => [...(actor?.items ?? [])].find((entry) => entry?.type === "melee" && pattern.test(String(entry.name)));
    let match;

    // Tossed Scraps: an attack roll at +12 within 20 feet; damage on a success (a critical success too — nothing more is printed).
    if ((match = /Requirements The [\w' -]+? has Grabbed Debris Effect The [\w' -]+? flings the debris at a target within (\d+) feet, making an attack roll with a \+(\d+) modifier\. On a success, the target takes @Damage\[\((\d+d\d+\+\d+)\)\[(\w+)\]\] damage\./i.exec(text))) {
        const hit = damage(`(${match[3]})[${match[4]}]`);
        return card("check", attack(match[2]), { criticalSuccess: hit, success: hit }, {
            fieldAction: "scraps", attackRoll: { map: true }, recipient: { count: 1, within: Number(match[1]) },
            question: "Is it holding debris from Grab Debris? Tossed Scraps discards it.",
            notes: ["It discards the debris and loses the abilities it gave. Apply its multiple attack penalty in the roll dialog."]
        });
    }
    // Bone Missile: 4 HP lost first, then a ranged Strike at +10 with a 20-foot range increment (six increments at most).
    if ((match = /yanks a rib from its ribcage to use as a javelin\. The [\w' -]+? loses @Damage\[(\d+)\[untyped\]\] HP, then makes a ranged Strike with an attack bonus of \[\[\/r \{1d20\+(\d+)\}#Attack\]\]\{\+\d+\} that deals @Damage\[\((\d+d\d+\+\d+)\)\[(\w+)\]\] damage with a range increment of (\d+) feet\./i.exec(html))) {
        const formula = `(${match[3]})[${match[4]}]`;
        return card("check", attack(match[2]), { criticalSuccess: damage(`2*${formula}`), success: damage(formula) }, {
            fieldAction: "bone", hpCost: Number(match[1]), attackRoll: { map: true, strike: true, increment: Number(match[5]) },
            recipient: { count: 1, within: 6 * Number(match[5]) },
            notes: ["A ranged Strike: apply its multiple attack penalty in the roll dialog. The range increment penalty is added for you."]
        });
    }
    // Bones of Stone: its hand Strike through a stone arm; PF2e's own switch adds the 4d6.
    if ((match = /Requirements (The target is standing on or adjacent to a stone surface)\. Frequency (once per round) Effect .*? makes a (hand) Strike against the target via this stone arm rather than using his own hand\. If the Strike hits, it deals @Damage\[(\d+)d(\d+)\[(\w+)\]\] damage\./i.exec(text))) {
        const rules = item.system?.rules ?? [];
        const toggle = rules.find((rule) => rule?.key === "RollOption" && rule.toggleable && rule.option);
        const hand = strikeOf(/^hand$/i);
        const dice = toggle && rules.find((rule) => rule?.key === "DamageDice" && [rule.predicate ?? []].flat().includes(toggle.option) &&
            [rule.selector].flat().includes("hand-damage") && Number(rule.diceNumber) === Number(match[4]) && rule.dieSize === `d${match[5]}` && rule.damageType === match[6]);
        if (!hand || !dice) return null;
        return {
            builtin: "strike-activity", actions: Number(item.system?.actions?.value) || 1, strides: 0, attackBonus: 0, damageBonus: 0, offGuard: false,
            oncePerFight: false, bound: true, strike: "hand", strikeRanged: false,
            onHit: { conditions: [], critical: null, push: null, damage: [], save: null, size: null },
            nativeToggle: { domain: toggle.domain ?? "all", option: toggle.option },
            gateRequires: true, requires: `${match[1]}, within 60 feet; ${match[2]}`,
            gmText: `Requirement: ${match[1]}, within 60 feet; ${match[2]}. As printed, a hit deals ${match[4]}d${match[5]} ${match[6]}; PF2e's own switch adds that to the hand's damage instead. Adjust the damage if you rule it replaces it.`,
            notes: ["Through a stone arm beside a creature within 60 feet — its own reach doesn't limit it."]
        };
    }
    // Lob Amoeba: its Lob Amoeba Strike's bonus, outside the multiple attack penalty; an amoeba beside the target on a success or failure.
    if ((match = /flings a @UUID\[(Compendium\.[\w-]+\.[\w-]+\.Actor\.[A-Za-z0-9]{16})\]\{Symbiotic Amoeba\} at a target within (\d+) feet—this is a ranged attack that doesn't count toward the [\w' -]+?['’]s multiple attack penalty, and its multiple attack penalty doesn't apply to this attack\./i.exec(html))) {
        const lob = strikeOf(/^lob amoeba$/i);
        const hurt = /Success The target takes @Damage\[\((\d+d\d+\+\d+)\)\[(\w+)\]\] and the symbiotic amoeba lands in a square adjacent to the target\./i.exec(text);
        if (!lob || !Number.isFinite(Number(lob.system?.bonus?.value)) || !hurt || !/Critical Failure The target takes no damage and the lobbed amoeba dies on impact/i.test(text)) return null;
        const hit = damage(`(${hurt[1]})[${hurt[2]}]`);
        return card("check", attack(lob.system.bonus.value), { criticalSuccess: hit, success: hit }, {
            fieldAction: "lob", attackRoll: { map: false }, recipient: { count: 1, within: Number(match[2]) },
            spawn: { name: "Symbiotic Amoeba", uuid: match[1], degrees: ["criticalSuccess", "success", "failure"], beside: true, initiative: null },
            question: "Lob a symbiotic amoeba at this target?",
            notes: ["A miss still lands an amoeba beside the target; a critical failure kills it on impact. Its multiple attack penalty neither applies nor rises."]
        });
    }
    // Wake the Dead: a creature that died within the last minute, beside it; on a failed Will save it rises as the linked undead, under its control.
    if ((match = /Frequency once per minute Requirements .*? is adjacent to a creature that died within the last minute Effect .*? animates the dead with a touch of (?:their|his|her) hand\. The creature must succeed at a @Check\[will\|dc:(\d+)\] save or arise as an? @UUID\[(Compendium\.[\w-]+\.[\w-]+\.Actor\.[A-Za-z0-9]{16})\]\{([^}]+)\}\./i.exec(text))) {
        const cap = /can control no more than (\w+) [\w ]+? at a time/i.exec(text);
        const NUM = { two: 2, three: 3, four: 4, five: 5, six: 6 };
        const max = cap ? (Number(cap[1]) || NUM[cap[1].toLowerCase()] || null) : null;
        if (cap && !max) return null;
        const rises = { ...none(), manualInstructions: ["Remove or hide the corpse's token."] };
        return card("save", save("will", match[1]), { failure: rises, criticalFailure: rises }, {
            fieldAction: "wake", recipient: { count: 1, within: 5, dead: "only" },
            spawn: { name: match[3], uuid: match[2], degrees: ["failure", "criticalFailure"], at: "target", initiative: "roll", ...(max ? { max } : {}) },
            question: "Did this creature die within the last minute, and has it not used Wake the Dead in the last minute?",
            notes: [max ? `It controls no more than ${max} at a time: the oldest past that are left for you to release.` : "They are loyal to it and act in its interest."]
        });
    }
    // Steal Soul: a dying creature's Fortitude save against a worse dying value; a dead one's soul, the GM's ruling.
    if ((match = /touches a dying creature or a creature that died within the past (\d+) days\. If the target is a dying creature, it must attempt a @Check\[fortitude\|dc:(\d+)\] save; on a failure, its dying value increases by (\d+) \(or (\d+) on a critical failure\)\./i.exec(html))) {
        const worse = (by) => ({ ...none(), effects: [{ kind: "condition", slug: "dying", value: by, duration: null, stack: { by } }] });
        return card("save", save("fortitude", match[2]), { failure: worse(Number(match[3])), criticalFailure: worse(Number(match[4])) }, {
            fieldAction: "soul", days: Number(match[1]), recipient: { count: 1, within: 5, dead: "allow" },
            notes: ["A dead creature gets no save: its soul is imprisoned until the cat sith is slain. Only Wish or Miracle can return it to life meanwhile."]
        });
    }
    // Feral Corruption: at 0 HP, into an animal within 100 feet — a Will save against possession for 7 days; the rest is the GM's.
    if ((match = /Trigger [\w' -]+? is reduced to 0 Hit Points and an animal .*? is within (\d+) feet Effect .*? casts his spirit into a nearby animal, which must attempt a @Check\[will\|dc:(\d+)\] save\. On a failure, the animal is possessed .*? for (\d+) days\./i.exec(text))) {
        const possessed = { ...none(), noteEffects: [{ label: "Possessed", text: "Possessed by its spirit (as the possession spell). Only effects that counteract a curse end it.", duration: { mode: "fixed", value: Number(match[3]), unit: "days", expiry: "turn-start", anchor: "effect-start" } }] };
        return card("save", save("will", match[2]), { failure: possessed, criticalFailure: possessed,
            criticalSuccess: { ...none(), manualInstructions: ["A critical success destroys it: rule it so once you've checked."] } }, {
            fieldAction: "feral", recipient: { count: 1, within: Number(match[1]) },
            question: "Was it just reduced to 0 Hit Points?",
            notes: ["No animal within range also destroys it. Its burial, paralysis and rebirth are yours to run."]
        });
    }
    // Baleful Gaze: a foe within its aura's range; Will at the aura's DC; failure as the aura (Dazzled), and mental damage only for a creature
    // the aura already affects — the GM says which as it's used.
    if ((match = /fixes her gaze upon a foe within range of her ([\w' -]+?) aura, the creature must attempt a Will save\. On a failure, it is affected as if by \1; if it was already affected by that aura, it also takes @Damage\[(\d+d\d+)\[(\w+)\]\] damage \((\d+d\d+) on a critical failure\)\. .*? can use Baleful Gaze on a given creature only once per turn\./i.exec(text))) {
        const aura = [...(actor?.items ?? [])].find((entry) => String(entry?.name ?? "").toLowerCase() === match[1].toLowerCase());
        const auraText = String(aura?.system?.description?.value ?? "");
        const range = /^\s*(?:<p>)?\s*(\d+) feet\./i.exec(auraText);
        const dc = /@Check\[will\|dc:(\d+)/i.exec(auraText);
        const condition = /must succeed at a @Check\[will\|[^\]]*\] save or become @UUID\[[^\]]+\]\{(Dazzled)\}/i.exec(auraText);
        const inflicts = [...(/@Check\[will\|[^\]]*options:([^\]|]+)/i.exec(auraText)?.[1] ?? "").split(",")].map((option) => option.trim()).filter((option) => /^inflicts:/.test(option));
        if (!range || !dc || !condition) return null;
        const as = () => ({ ...none(), effects: [{ kind: "condition", slug: condition[1].toLowerCase(), value: null, duration: null }] });
        const hurt = (dice) => ({ ...as(), damage: { mode: "formulas", formulas: [{ formula: `${dice}[${match[3]}]` }], rollScope: "target" } });
        return card("save", save("will", dc[1]), { failure: as(), criticalFailure: as() }, {
            fieldAction: "gaze", aura: aura.name, recipient: { count: 1, within: Number(range[1]), enemy: true }, ...(inflicts.length ? { saveOptions: inflicts } : {}),
            affectedOutcomes: { criticalSuccess: none(), success: none(), failure: hurt(match[2]), criticalFailure: hurt(match[4]) },
            notes: [`The dazzled lasts as the aura's does: as long as the creature keeps beginning its turn within ${range[1]} feet of it.`]
        });
    }
    // Paint: one claw's blood for one of three illusions, all claws' (two or more) for one of two; the paint statistic's +20 and DC 28, 5th rank.
    if ((match = /Requirements (The [\w' -]+? has fresh blood applied to a claw using Dab) Effect .*? expends the blood on one claw to paint an illusion with the efects of one of the following spells: (.+?)\. The Paint action gains the traits of the spell it's reproducing, .*? spell attack modifer of @Check\[([\w-]+)\|against:ac\]\{\+(\d+)\} and DC (\d+) for these efects, which are heightened to (\d+)(?:st|nd|rd|th) rank\. If they have fresh blood applied to two or more claws, .*? to instead produce the effects of (.+?)\. (Any effects produced by this ability .+)$/i.exec(text))) {
        const links = (words) => [...words.matchAll(/@UUID\[(Compendium\.pf2e\.spells-srd\.Item\.\w{16})\]\{([^}]+)\}/g)];
        const one = links(match[2]), all = links(match[7]);
        const special = (item.system?.rules ?? []).find((rule) => rule?.key === "SpecialStatistic" && rule.slug === match[3]);
        const bonus = (item.system?.rules ?? []).find((rule) => rule?.key === "FlatModifier" && [rule.selector].flat().includes(match[3]));
        if (one.length !== 3 || all.length !== 2 || !special || Number(bonus?.value) !== Number(match[4])) return null;
        const cast = ([, uuid, name], claws, confirm = null) => ({ name: `${name} (${claws})`, plan: { builtin: "cast-spell", source: { name: `${item.name} (${name})`, uuid: item.uuid ?? null, slug: item.system?.slug ?? null },
            spell: { uuid, name }, rank: Number(match[6]), dc: Number(match[5]), attack: Number(match[4]), tradition: null, self: false, notes: [], ...(confirm ? { confirm } : {}) } });
        return {
            builtin: "modes", actions: Number(item.system?.actions?.value) || 1, showNotes: true,
            modes: [...one.map((link) => cast(link, "one claw's blood")), ...all.map((link) => cast(link, "every bloodied claw — two or more", "Does it have fresh blood on two or more claws? This spends the blood on all of them."))],
            gateRequires: true, requires: `${match[1]}; Cloak of Colors and Vibrant Pattern need two or more, and spend them all`,
            notes: [match[8].replace(/\befects\b/g, "effects"), "Paint spends the blood on the claw used (all of them for Cloak of Colors or Vibrant Pattern); a claw still fresh can Paint again."]
        };
    }
    return null;
}
