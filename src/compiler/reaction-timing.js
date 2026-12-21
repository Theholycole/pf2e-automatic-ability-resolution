// (Follow-up audit C4, 2026-12-20) Reaction timing: what comes before a Strike, and reactions whose trigger the GM confirms. Each read from
// its own printed words; null for anything else.
// - Before the Strike: Sudden Throw (the target's Perception check first, off-guard to that Strike on a failure), Gut Shot (off-guard to that
//   Strike, its 1d4 on itself hit or miss), Gruesome Strike (the champion's extra damage once more, a Fortitude save, immune 24 hours either
//   way).
// - A reaction Strike with what it brings on a hit, used from the sheet after the GM confirms the trigger: Retributive Glare, My Fight!,
//   Felling Ambush, Retaliate.
// - A reaction card the module offers on its trigger: Vomit (damaged), Counter-Charge (a critically failed melee Strike on it), Nauseating
//   Glyphs (+2 AC against the hit, then its glare on an adjacent creature or itself).
// - A free action at its trigger: Trigger Memory (once ever for each creature).
import { inlineTags, readCheck, readDamage, immunityDetails } from "./inline.js";

const plainOf = (html) => String(html ?? "")
    .replace(/@UUID\[[^\]]*\]\{([^}]*)\}/g, "$1")
    .replace(/@Damage\[(?:[^[\]]|\[[^\]]*\])*\](?:\{[^}]*\})?/g, "DMG")
    .replace(/@Check\[[^\]]*\](?:\{[^}]*\})?/g, "CHECK")
    .replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/[’]/g, "'").replace(/\s+/g, " ").trim();

const NEXT_TURN_END = { mode: "fixed", value: 1, unit: "rounds", expiry: "turn-end", anchor: "source-turn" };
const THIS_TURN_END = { mode: "fixed", value: 0, unit: "rounds", expiry: "turn-end", anchor: "source-turn" };

export function reactionTiming(item, { base, none, actor = null, ownAffliction = null, nativeToggleFor = null } = {}) {
    const type = item.system?.actionType?.value;
    const html = String(item.system?.description?.value ?? "");
    const words = plainOf(html);
    const checks = inlineTags(html, "Check").map(readCheck);
    const damages = inlineTags(html, "Damage").map(readDamage);
    const actions = Number(item.system?.actions?.value) || 1;
    const owner = actor ?? item.actor ?? item.parent;
    const strikeNames = [...(owner?.items ?? [])].filter((entry) => entry?.type === "melee").map((entry) => String(entry.name ?? "").toLowerCase());
    const has = (name) => strikeNames.includes(name);
    const activity = (rest) => ({ builtin: "strike-activity", actions, strides: 0, attackBonus: 0, damageBonus: 0, offGuard: false, requires: null, oncePerFight: false, bound: true, ...rest, onHit: { conditions: [], critical: null, push: null, damage: [], save: null, size: null, ...rest.onHit } });
    const row = (effects = [], extra = {}) => ({ ...none(), effects, ...extra });
    const card = (resolution, extra = {}) => ({ ...base(item), targeting: { target: "1 creature", range: null, area: null }, trigger: { event: "use" }, lockTargets: true, showNotes: true, ...extra, resolution });
    const saveCheck = (check, traits = null) => ({ roll: "save", statistic: check.statistic, basic: false, against: { dc: "fixed", value: check.dc }, ...(traits?.length ? { traits } : {}) });
    const outcomes = (byDegree) => ({ criticalSuccess: none(), success: none(), failure: none(), criticalFailure: none(), ...byDegree });
    const condition = (slug, value = null, duration = null, extra = {}) => ({ kind: "condition", slug, value, duration, ...extra });
    const automatic = { roll: "automatic", statistic: "automatic" };
    const requirement = (text) => (text ? { requires: text.replace(/\.$/, ""), gateRequires: true } : {});
    const trigger = /\bTrigger (.+?) (?:Requirements (.+?) )?Effect /.exec(words);

    // Sudden Throw: "quickly draws a thrown weapon and makes a ranged Strike with it. His target must succeed at a DC 22 Perception check or be
    // caught Off-Guard by the attack" — the check first, at the creature it throws at; a failure, off-guard to its next attack at it.
    if (type === "action" && /^[\w' -]+? quickly draws a thrown weapon and makes a ranged Strike with it\. (?:His|Her|Its|Their) target must succeed at a CHECK check or be caught Off-Guard by the attack\.$/.test(words) && checks.length === 1 && checks[0].statistic === "perception" && checks[0].dc) {
        const caught = row([condition("off-guard", null, THIS_TURN_END, { scope: { against: "actor", attacks: "any", uses: 1 } })]);
        return activity({
            strike: "ranged", strikeRanged: true, thrown: true, strikeAssist: true, bindTarget: true, recipient: { count: 1 },
            atUse: [card({ kind: "save", check: saveCheck(checks[0]), sharedDamage: null, outcomes: outcomes({ failure: caught, criticalFailure: structuredClone(caught) }) }, {
                targeting: { target: "the creature it throws at", range: null, area: null }, recipient: { count: 1 }, offGuardFor: { thrown: true },
                notes: ["Its Perception check first; on a failure it's off-guard to this Strike."],
                manual: `the target rolls a DC ${checks[0].dc} Perception check; on a failure it's off-guard to this Strike`
            })],
            notes: ["It draws a thrown weapon as part of this.", "Target the creature first; then its thrown Strike from the sheet."]
        });
    }

    // Gut Shot: "Frequency once per round Requirements The gunner is flanked by two or more creatures and the gunner's pistol is loaded Effect …
    // makes a flintlock pistol Strike against an adjacent creature, who becomes Off-Guard against this Strike. The gunner takes 1d4 piercing damage."
    const gut = /^Frequency once per round Requirements (.+?) Effect .*? makes an? ([\w' -]+?) Strike against an adjacent creature, who becomes Off-Guard against this Strike\. The [\w' -]+? takes DMG damage\.$/.exec(words);
    if (type === "action" && gut && damages.length === 1 && has(gut[2].toLowerCase())) {
        const exposed = row([condition("off-guard", null, THIS_TURN_END, { scope: { against: "actor", attacks: "any", uses: 1 } })]);
        const hurt = { ...none(), damage: { mode: "formulas", formulas: [{ formula: damages[0] }], rollScope: "outcome" }, effects: [] };
        return activity({
            strike: gut[2].toLowerCase(), oncePerRound: true, strikeAssist: true, bindTarget: true, recipient: { count: 1, within: 5 },
            ...requirement(gut[1]),
            atUse: [
                card({ kind: "check", check: automatic, sharedDamage: null, outcomes: outcomes({ success: exposed }) }, {
                    targeting: { target: "an adjacent creature", range: "touch", area: null }, recipient: { count: 1, within: 5 }, offGuardFor: { strike: gut[2].toLowerCase() },
                    notes: ["Off-guard to this Strike."], manual: "the target is off-guard to this Strike"
                }),
                card({ kind: "check", check: automatic, sharedDamage: null, outcomes: outcomes({ success: hurt }) }, {
                    targeting: { target: "self", range: null, area: null }, self: true,
                    notes: ["Its own damage, hit or miss."], manual: `it takes ${damages[0].replace(/\[(\w+)\]$/, " $1")} damage`
                })
            ],
            notes: ["Once per round.", `Target the adjacent creature first; then its ${gut[2].toLowerCase()} Strike from the sheet.`]
        });
    }

    // Gruesome Strike: "Requirements Your Strikes currently deal extra damage from your champion's reaction. Make a Strike against the creature
    // that triggered your champion's reaction. If you hit, double the extra damage …, and the target must succeed at a DC 40 Fortitude save or be
    // Drained 1. Regardless of the result, the creature is temporarily immune to your Gruesome Strike for 24 hours." — the extra damage its own
    // champion reaction prints ("your Strikes against it deal 3 extra spirit damage"), once more on a hit.
    const gruesome = /^Requirements (Your Strikes currently deal extra damage from your champion's reaction)\. Make a Strike against the creature that triggered your champion's reaction\. If you hit, double the extra damage the target takes from your reaction, and the target must succeed at a CHECK save or be Drained (\d+)\. (Regardless of the result, the creature is temporarily immune to your [\w' -]+? for (\d+) hours)\.$/.exec(words);
    if (type === "action" && gruesome && checks.length === 1 && checks[0].save && checks[0].dc) {
        const extras = [...(owner?.items ?? [])].filter((entry) => entry?.type === "action" && entry?.system?.actionType?.value === "reaction")
            .map((entry) => /your Strikes against (?:it|them) deal (\d+) extra (\w+) damage/i.exec(plainOf(entry.system?.description?.value))).filter(Boolean);
        if (extras.length !== 1) return null;
        const drained = row([condition("drained", Number(gruesome[2]))]);
        return activity({
            strike: null, anyStrike: true, bindTarget: true, recipient: { count: 1 },
            ...requirement("Its Strikes deal extra damage from its champion's reaction — at the creature that triggered that reaction"),
            onHit: {
                damage: [`${extras[0][1]}[${extras[0][2].toLowerCase()}]`],
                save: card({ kind: "save", check: saveCheck(checks[0]), sharedDamage: null, outcomes: outcomes({ failure: drained, criticalFailure: structuredClone(drained) }) }, { targeting: { target: "the creature the Strike hit", range: "touch", area: null } })
            },
            strikeImmunity: { ...immunityDetails(gruesome[3]), degrees: ["criticalSuccess", "success", "failure", "criticalFailure"] },
            notes: ["Only the champion reaction's extra damage is doubled: the card adds it once more on a hit.", "Immune to it for 24 hours whatever the result."]
        });
    }

    if (type === "reaction" && trigger) {
        const effect = words.slice(words.indexOf(" Effect ") + 8);
        // Retributive Glare: "Trigger A creature within 60 feet damages Viro Effect … makes a flaming gaze Strike against the triggering creature.
        // This ranged attack doesn't trigger reactions, and if it's a critical hit, the target also takes 1d8 persistent fire damage."
        const glare = /^.*? makes an? ([\w' -]+?) Strike against the triggering creature\. This ranged attack doesn't trigger reactions, and if it's a critical hit, the target also takes DMG damage\.$/.exec(effect);
        if (glare && damages.length === 1 && has(glare[1].toLowerCase())) return activity({
            strike: glare[1].toLowerCase(), bindTarget: true, recipient: { count: 1, within: 60 },
            trigger: { event: "hit-by", reaction: true, melee: false, within: 60, confirm: "Did that creature damage it?" },
            onHit: { criticalDamage: [damages[0]] },
            notes: ["This ranged attack doesn't trigger reactions."]
        });
        // My Fight!: "… makes a melee Strike against the triggering creature, or a void bolt Strike if the creature isn't within his reach. If the
        // Strike is a success, the creature must attempt a DC 7 flat check (or a DC 12 flat check if … a critical success). On a failure, the
        // triggering action is disrupted."
        const fight = /^[\w' -]+? makes a melee Strike against the triggering creature, or an? ([\w' -]+?) Strike if the creature isn't within (?:his|her|its|their) reach\. If the Strike is a success, the creature must attempt a CHECK \(or a CHECK if [\w' -]+? Strike was a critical success\)\. On a failure, the triggering action is disrupted\.$/.exec(effect);
        if (fight && checks.length === 2 && checks.every((check) => check.statistic === "flat" && check.dc) && has(fight[1].toLowerCase())) {
            const flat = (dc) => card({ kind: "save", check: { roll: "save", statistic: "flat", basic: false, against: { dc: "fixed", value: dc } }, sharedDamage: null, outcomes: outcomes({ failure: row([], { manualInstructions: ["The triggering action is disrupted."] }), criticalFailure: row([], { manualInstructions: ["The triggering action is disrupted."] }) }) }, { targeting: { target: "the creature the Strike hit", range: "touch", area: null } });
            const melee = strikeNames.filter((name) => name !== fight[1].toLowerCase());
            return activity({
                strike: null, strikes: [...melee, fight[1].toLowerCase()], farStrike: fight[1].toLowerCase(), bindTarget: true, recipient: { count: 1 },
                ...requirement(trigger[2]),
                onHit: { save: flat(checks[0].dc), saveOn: "success", criticalSave: flat(checks[1].dc) },
                notes: [`Trigger (the GM's call): ${trigger[1]}.`, `A melee Strike if the creature is within its reach, otherwise its ${fight[1].toLowerCase()} Strike.`]
            });
        }
        // Felling Ambush: "Trigger A creature moves within 10 feet … Requirements … disguised as trees or logs Effect … makes a log Strike against the
        // triggering creature. If the attack hits, the creature must attempt a DC 30 Reflex save or be knocked Prone."
        const ambush = /^.*? makes an? ([\w' -]+?) Strike against the triggering creature\. If the attack hits, the creature must attempt a CHECK save or be knocked Prone\.$/.exec(effect);
        if (ambush && checks.length === 1 && checks[0].save && checks[0].dc && has(ambush[1].toLowerCase())) {
            const prone = row([condition("prone")]);
            return activity({
                strike: ambush[1].toLowerCase(), bindTarget: true,
                ...(/^A creature moves within (\d+) feet\b/.test(trigger[1]) ? { recipient: { count: 1, within: Number(/^A creature moves within (\d+) feet\b/.exec(trigger[1])[1]) } } : { recipient: { count: 1 } }),
                ...requirement(trigger[2]),
                onHit: { save: card({ kind: "save", check: saveCheck(checks[0]), sharedDamage: null, outcomes: outcomes({ failure: prone, criticalFailure: structuredClone(prone) }) }, { targeting: { target: "the creature the Strike hit", range: "touch", area: null }, saveOptions: checks[0].options?.length ? [...checks[0].options] : ["inflicts:prone"] }) },
                notes: [`Trigger (the GM's call): ${trigger[1]} — its Strike at that creature.`]
            });
        }
        // Retaliate: "Trigger A creature within the thorn guardian's reach attacks the guardian's ward Effect … makes a briar Strike against the
        // triggering creature. If it hits, it deals an additional 2d6 bleed." — its sheet's own Retaliate switch where it adds exactly that.
        const retaliate = /^.*? makes an? ([\w' -]+?) Strike against the triggering creature\. If it hits, it deals an additional DMG\.?$/.exec(effect);
        const bleed = damages.length === 1 ? /^(\d+)d(\d+)\[bleed\]$/.exec(damages[0]) : null;
        if (retaliate && bleed && has(retaliate[1].toLowerCase()) && /^A creature within [\w' -]+? reach attacks [\w' -]+? ward$/.test(trigger[1])) {
            const strike = retaliate[1].toLowerCase();
            const native = nativeToggleFor ? nativeToggleFor(item, [{ dice: Number(bleed[1]), die: Number(bleed[2]), type: "bleed" }], (selector) => selector === `${strike.replace(/\s+/g, "-")}-damage`) : null;
            return activity({
                strike, bindTarget: true, recipient: { count: 1 },
                trigger: { event: "attacked", reaction: true, allies: true, within: "reach", confirm: "Is that creature its ward?" },
                onHit: { damage: native ? [] : [`${bleed[1]}d${bleed[2]}[persistent,bleed]`] },
                ...(native ? { nativeToggle: native } : {}),
                notes: native ? [] : [`Leave its sheet's ${item.name} switch off: the card adds the bleed.`]
            });
        }
        // Vomit: "Trigger The dezullon is damaged by an attack Effect … vomits … into an adjacent unoccupied space … Creatures adjacent to the dezullon
        // must succeed at a DC 28 Reflex save or be splashed with a dose of the dezullon's amnesia venom." — its own venom's save after a failure.
        const vomit = /^The [\w' -]+? is damaged by an attack$/.test(trigger[1]) ? /^.*? into an adjacent unoccupied space, (.+?)\. Creatures adjacent to the [\w' -]+? must succeed at a CHECK save or be splashed with a dose of the [\w' -]+?'s ([\w' -]+?)\.$/.exec(effect) : null;
        if (vomit && checks.length === 1 && checks[0].save && checks[0].dc && ownAffliction) {
            const venom = ownAffliction(item, owner, vomit[2].toLowerCase());
            if (!venom?.resolution?.afflictionHandoff) return null;
            const splashed = () => ({ ...none(), followUps: [{ kind: "save", check: venom.resolution.check, outcomes: venom.resolution.outcomes, afflictionHandoff: venom.resolution.afflictionHandoff }] });
            return {
                ...base(item),
                targeting: { target: "each creature adjacent to it", range: null, area: { type: "emanation", value: 5 }, around: true },
                trigger: { event: "damaged", reaction: true, confirm: "Was it damaged by an attack?" },
                resolution: { kind: "save", check: saveCheck(checks[0]), sharedDamage: null, outcomes: outcomes({ failure: splashed(), criticalFailure: splashed() }) },
                showNotes: true,
                notes: ["Place what it vomits in an adjacent unoccupied space by hand (a body or a moving zombie)."]
            };
        }
        // Counter-Charge: "Trigger A creature Strides within reach of the warrior and critically fails to Strike the warrior with a melee weapon Effect
        // … the triggering creature falls Prone and takes (2d6+5) bludgeoning damage. The rhino warrior is Off-Guard until the end of their next turn."
        const charge = /^A creature Strides within reach of the [\w' -]+? and critically fails to Strike the [\w' -]+? with a melee weapon$/.test(trigger[1]) ? /^.*? the triggering creature falls Prone and takes DMG damage\. The [\w' -]+? is Off-Guard until the end of (?:its|their|his|her) next turn\.$/.exec(effect) : null;
        if (charge && damages.length === 1) {
            const knocked = { ...none(), damage: { mode: "formulas", formulas: [{ formula: damages[0] }], rollScope: "outcome" }, effects: [condition("prone"), condition("off-guard", null, NEXT_TURN_END, { recipient: "self" })] };
            return {
                ...base(item),
                targeting: { target: "the triggering creature", range: "touch", area: null },
                trigger: { event: "foe-mishap", reaction: true, onSelf: true, within: "reach", confirm: "Did it Stride within reach first, and was it a melee weapon Strike?" },
                lockTargets: true,
                resolution: { kind: "check", check: automatic, sharedDamage: null, outcomes: outcomes({ success: knocked }) },
                showNotes: true,
                notes: ["It is off-guard until the end of its next turn."]
            };
        }
        // Nauseating Glyphs: "Trigger Lord Pandelay is hit by a weapon Strike Effect … increasing Pandelay's AC against the strike by 2 to AC 26 …
        // any adjacent creature; that creature must succeed at a DC 21 Will save or become Sickened 1 … (Sickened 2 on a critical failure). If there
        // are no viable targets … in an adjacent space …, then the nauseating glyphs affect Pandelay himself, and he must attempt the DC 21 Will save."
        const glyphs = /^[\w' -]+? is hit by a weapon Strike$/.test(trigger[1]) ? /increasing [\w' -]+? AC against the strike by (\d+) to AC (\d+)\b.*? focus on any adjacent creature; that creature must succeed at a CHECK save or become Sickened (\d+) .*?\(Sickened (\d+) on a critical failure\)\. If there are no viable targets .*? affect [\w' -]+? (?:himself|herself|itself|themselves|themself), and (?:he|she|it|they) must attempt the CHECK save\.$/.exec(effect) : null;
        if (glyphs && checks.length === 2 && checks[0].save && checks[0].dc && checks[1].dc === checks[0].dc) {
            const glare = card({ kind: "save", check: saveCheck(checks[0], [...(item.system?.traits?.value ?? [])]), sharedDamage: null, outcomes: outcomes({ failure: row([condition("sickened", Number(glyphs[3]))]), criticalFailure: row([condition("sickened", Number(glyphs[4]))]) }) }, {
                targeting: { target: "an adjacent creature, or itself when none", range: "touch", area: null }, lockTargets: false, recipient: { count: 1, within: 5 }, adjacentElseSelf: true,
                saveOptions: ["inflicts:sickened"]
            });
            return { builtin: "ac-reaction", value: Number(glyphs[1]), when: "hit", strikeOnly: true, afterUse: glare, notes: [`AC ${glyphs[2]} against this Strike; then its glare at an adjacent creature (itself when none is beside it).`] };
        }
    }

    // Trigger Memory: "Trigger A gatewalker attempts to Strike a Guest or target a Guest with a spell Effect The first time a gatewalker … must make
    // a successful DC 25 Will save or become Frightened 1 (Frightened 2 on a critical failure), after which the character is immune to Trigger
    // Memory." — once ever for each creature, whichever Guest.
    const memory = type === "free" && trigger ? /^The first time (.+?), .*? The character must make a successful CHECK save or become Frightened (\d+) \(Frightened (\d+) on a critical failure\), after which the character is immune to ([\w' -]+?)\.$/.exec(words.slice(words.indexOf(" Effect ") + 8)) : null;
    if (memory && checks.length === 1 && checks[0].save && checks[0].dc) {
        return card({ kind: "save", check: saveCheck(checks[0], [...(item.system?.traits?.value ?? [])]), sharedDamage: null, outcomes: outcomes({ failure: row([condition("frightened", Number(memory[2]))]), criticalFailure: row([condition("frightened", Number(memory[3]))]) }) }, {
            targeting: { target: "the triggering creature", range: null, area: null },
            trigger: { event: "use", immunity: { scope: "target", raw: `after which the character is immune to ${memory[4]}`, duration: { value: -1, unit: "unlimited" }, degrees: ["criticalSuccess", "success", "failure", "criticalFailure"], against: "all" } },
            recipient: { count: 1 },
            ...requirement(`The first time ${memory[1]}`),
            saveOptions: ["inflicts:frightened"]
        });
    }
    return null;
}
