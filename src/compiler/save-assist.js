// (2026-12-20, Astra's saves audit, its "Save assist" family.) An action whose one printed save no reading plays — "The target must attempt a
// DC 24 Will save to resist the invitation. On a failed save, roll 1d6 …" — offered as that save at its use: each creature rolls on the card,
// its degree shown with the printed results for that degree; what follows (a table, a choice, an effect that lasts) the GM applies by hand.
// Only one save (the same statistic and DC however often it's named), no damage of its own.
// (Recheck 30: a damage tag's own label first — "(4[splash])[fire]" nests brackets the general pattern can't hold.)
const plain = (html) => String(html ?? "").replace(/@Damage\[(?:[^\[\]]|\[(?:[^\[\]]|\[[^\[\]]*\])*\])*\]\{([^}]*)\}/g, "$1").replace(/@UUID\[[^\]]*\]\{([^}]*)\}/g, "$1").replace(/@Check\[(\w+)\|dc:(\d+)[^\]]*\](?:\{([^}]*)\})?/g, (_, stat, dc, label) => label ?? `DC ${dc} ${stat[0].toUpperCase()}${stat.slice(1)}`).replace(/\[\[\/gmr ([^\]#]+?)\s*(?:#[^\]]*)?\]\](?:\{([^}]*)\})?/g, (_, formula, label) => label ?? formula).replace(/@Damage\[\(?([^\[\]]+?)\)?\[([^\]]*)\][^\]]*\](?:\{([^}]*)\})?/g, (_, formula, type, label) => label ?? (/^(?:healing|untyped)?$/i.test(type) ? formula : `${formula} ${type.replace(/,/g, " ")}`)).replace(/@Template\[(?:type:)?(\w+)\|distance:(\d+)[^\]]*\](?:\{([^}]*)\})?/g, (_, type, distance, label) => label ?? `${distance}-foot ${type}`).replace(/@\w+\[[^\]]*\](?:\{([^}]*)\})?/g, (_, label) => label ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const DEGREES = ["criticalSuccess", "success", "failure", "criticalFailure"];
// (Only these, by name, applied by the card: "must succeed at a DC 21 Will save or become Sickened 1 (Sickened 2 on a critical failure)".)
const CONDITIONS = new Set(["blinded", "clumsy", "confused", "dazzled", "deafened", "doomed", "drained", "enfeebled", "fascinated", "fatigued", "frightened", "off-guard", "sickened", "slowed", "stunned", "stupefied"]);
// (Recheck 16: any other sentence naming a condition — these and the ones the card doesn't apply — or changing a creature keeps it the GM's.)
const ELSEWHERE = new RegExp(String.raw`\b(?:${[...CONDITIONS, "flat-footed", "grabbed", "prone", "restrained", "immobilized", "quickened", "paralyzed", "petrified", "unconscious", "controlled", "fleeing"].join("|")}|immune|can't|cannot|unable|instead|until|curse|AC|bonus|penalty|damage)\b`, "i");
const CONDS = String.raw`[A-Z][a-z-]+(?: \d)?(?: and [A-Z][a-z-]+(?: \d)?)*`;
const SHAPES = [
    new RegExp(String.raw`^(?:[^.]*?; )?[A-Za-z][^.;]*? must (?:immediately )?succeed at a DC \d+ \w+ save or (?:become|be) (${CONDS})(?: from [^.(]+?)?(?: for (\d+) (round|minute)s?)?(?: \((${CONDS}) on a critical failure\))?\.$`),
    new RegExp(String.raw`^The (?:target|creature) becomes (${CONDS})(?: for (\d+) (round|minute)s?)? on a failed DC \d+ \w+ save \((${CONDS}) on a critical failure\)\.$`),
    new RegExp(String.raw`^(?:A|Each) creature in the area becomes (${CONDS})(?: for (\d+) (round|minute)s?)? if (?:they|it) fails? a DC \d+ \w+ save \((${CONDS}) on a critical failure\)\.$`)
];
const conditionsOf = (words, time, unit) => {
    const list = String(words ?? "").split(" and ").map((word) => /^([A-Za-z-]+)(?: (\d))?$/.exec(word.trim())).map((match) => match && { slug: match[1].toLowerCase(), value: match[2] ? Number(match[2]) : null });
    if (list.some((entry) => !entry || !CONDITIONS.has(entry.slug))) return null;
    return list.map(({ slug, value }) => ({ kind: "condition", slug, value, duration: time ? { mode: "fixed", value: Number(time), unit: `${unit.toLowerCase()}s`, expiry: "turn-start" } : null }));
};
const none = () => ({ damage: { mode: "none", multiplier: 0, sourceComponentIds: [] }, effects: [] });

export function saveAssist(item) {
    // (An action only: a reaction's or free action's save waits on its trigger's own reading.)
    if (item?.type !== "action" || item.system?.actionType?.value !== "action") return null;
    const html = String(item.system?.description?.value ?? "");
    if (/@Damage\[/.test(html)) return null;
    const checks = [...html.matchAll(/@Check\[(fortitude|reflex|will)\|([^\]]*)\]/gi)].map(([, statistic, rest]) => ({ statistic: statistic.toLowerCase(), dc: Number(/(?:^|\|)dc:(\d+)/.exec(rest)?.[1]), basic: /(?:^|\|)basic(?:\||$)/.test(rest) }));
    if (!checks.length || checks.some((check) => !Number.isFinite(check.dc))) return null;
    const keys = new Set(checks.map((check) => `${check.statistic}|${check.dc}|${check.basic}`));
    // (Any other check — a flat check, a skill — or a second save: the GM's.)
    if (keys.size !== 1 || /@Check\[(?!fortitude|reflex|will)/i.test(html)) return null;
    const [{ statistic, dc, basic }] = checks;
    const text = plain(html);
    const sentences = text.split(/(?<=[.!?])\s+(?=[A-Z(])/);
    // (Its save at its use only — one taken at the end of each turn, each day, each time it Strikes is the GM's at that time.)
    const asked = sentences.find((sentence) => /\bDC \d+ (?:Fortitude|Reflex|Will)\b/.test(sentence));
    if (!asked || /\b(?:at the (?:end|start|beginning) of each|each (?:day|time|round|turn|hour)|whenever|later saving throw)\b/i.test(asked)) return null;
    // (Not another family's: a save after its Strikes hit — bound to that Strike; one that moves or holds a creature; a spell it casts;
    // Hit Points it takes or gives — those wait for their own readings.)
    if (/spells-srd\./.test(html) || /\bspells?\b|\bmind reading\b|\bdream|\bHit Points\b|\bRequirements?\b[^.]*\bStrike\b/i.test(`${item.name}. ${plain(html)}`)) return null;
    const about = sentences.filter((sentence) => sentence === asked || /\b(?:critical(?:ly)? (?:success|failure)|On a (?:failure|success|failed save))\b/i.test(sentence)).join(" ");
    // (Recheck 16: a save rolled another way — a bonus only sometimes, whichever creature is better, automatic for some — the GM's.)
    if (/\b(?:bonus|penalty|whichever|automatically|otherwise)\b/i.test(about)) return null;
    if (/\b(?:Strikes?|hits?|flurry)\b|\b(?:Strides?|Steps?|Fly|Flies|Swims?|Burrows?|moved?|moves|pushed|pulled|Shoved?|Trample[ds]?|teleport(?:s|ed)?|knocked|Grab(?:bed)?|Restrained|swallowed|Engulf(?:ed)?|struck|damage|Immobilized|suffocat\w*|Speed|Escapes?|adjacent|wraps?|swap\w*|unwilling)\b|\bHit Points\b|\bHP\b|\btemporary\b/i.test(about)) return null;
    // (Explicit degrees in one plain sentence, nothing else in its words that changes a creature: applied by the card.)
    const outcomes = Object.fromEntries(DEGREES.map((degree) => [degree, none()]));
    // (Its recharge — "can't Flick Oil for 1d4 rounds" — is the card's own, not another effect.)
    // (Recheck 16: only a recharge from its use — "can't Flick Oil for 1d4 rounds"; one from when something ends — Inhabit Object's "At this point
    // … can't Inhabit an Object again" — is the GM's, said in the GM's text.)
    const rechargeSentence = sentences.find((sentence) => /\bcan't [^.]*?(?:again )?for \d+d\d+ rounds\b/i.test(sentence)) ?? null;
    const fromUse = rechargeSentence && !/\b(?:At this point|when|after|ends?|leaves?|destroyed)\b/i.test(rechargeSentence);
    const recharge = fromUse ? /\[\[\/gmr (\d+d\d+) #Recharge/i.exec(html)?.[1] ?? /\bcan't [^.<]*? for \[\[\/gmr (\d+d\d+)[^\]]*\]\]/i.exec(html)?.[1] ?? null : null;
    const requirement = /\b(?:Requirements?|Prerequisites?|Trigger)\b/.test(text);
    const others = sentences.filter((sentence) => sentence !== asked && !(recharge && sentence === rechargeSentence));
    const shaped = SHAPES.map((shape) => shape.exec(asked)).find(Boolean);
    const failed = shaped && conditionsOf(shaped[1], shaped[2], shaped[3] ?? "");
    const worse = shaped && (shaped[4] ? conditionsOf(shaped[4], shaped[2], shaped[3] ?? "") : failed);
    // (Recheck 16: and nothing it needs first — Remove Face's "impersonating a creature with a face" — the card can't see.)
    const applied = Boolean(failed && worse && !requirement && !others.some((sentence) => ELSEWHERE.test(sentence)));
    if (applied) { outcomes.failure.effects = failed; outcomes.criticalFailure.effects = worse; }
    // (Recheck 16: the printed words go to the GMs alone — they may name what's to come — and whole; the card says only that the GM applies them.)
    const notes = applied ? [] : ["The GM applies its results by hand."];
    const gmText = applied ? null : text;
    const area = /@Template\[(?:type:)?(emanation|burst|cone|line)\|distance:(\d+)/i.exec(html);
    // (Recheck 16: the range its save is at — Siren's "Creatures within 30 feet who fail", not how far it's heard.)
    const ranges = [...text.matchAll(/\bwithin (\d+) feet\b/gi)].map((match) => Number(match[1]));
    const range = /\bwithin (\d+) feet\b/i.exec(asked)?.[1] ?? (new Set(ranges).size === 1 ? ranges[0] : null);
    const single = !area && !/\b(?:each|all|any)\b[^.]*?\bcreatures?\b|\bcreatures\b/i.test(asked);
    return {
        modelVersion: 13,
        source: { name: item.name, slug: item.system?.slug ?? null, uuid: item.uuid ?? null, type: "action" },
        rank: 1,
        traits: [...(item.system?.traits?.value ?? [])],
        activation: { time: item.system?.actionType?.value === "action" ? `${item.system?.actions?.value ?? 1}` : item.system.actionType.value, traits: [] },
        automation: { level: applied ? "automatic" : "assisted" },
        targeting: { target: area ? null : single ? "1 creature" : "each creature it names", range: !area && range ? `${range} feet` : null, area: area ? { type: area[1].toLowerCase(), value: Number(area[2]) } : null },
        // (Recheck 16: a card for one creature holds to one in reach, on posting and on retarget.)
        ...(single && range ? { recipient: { count: 1, living: false, within: Number(range) } } : {}),
        trigger: { event: "use", ...(recharge ? { recharge: { formula: recharge, unit: "rounds" } } : {}) },
        resolution: { kind: "save", check: { roll: "save", statistic, basic, against: { dc: "fixed", value: dc } }, sharedDamage: null, outcomes },
        notes,
        ...(gmText ? { gmText } : {}),
        showNotes: !applied,
        assist: !applied
    };
}

// (Saves audit, "Recovery": an adventure creature's action that heals itself — "devours a bite of flesh and regains 4d6 Hit Points" — its
// healing rolled for it, PF2e's own roll and Apply; what it needs first (a corpse beside it, a wax cauldron) the GM confirms before anything is
// rolled; its other words with the roll. Not healing another creature, over time, or after a Strike.)
export function selfRecovery(item) {
    if (item?.type !== "action" || item.system?.actionType?.value !== "action") return null;
    const html = String(item.system?.description?.value ?? "");
    const pools = [...html.matchAll(/@Damage\[\(?(.+?)\)?\[([a-z,]+)\](?:\|[^\]]*)?\]/gi)];
    // (Not with a PF2e effect of its own to add — Metabolize Mutagen's — nor a check.)
    if (pools.length !== 1 || pools[0][2].toLowerCase() !== "healing" || /@Check\[|spells-srd\.|\{Effect: /.test(html)) return null;
    const formula = pools[0][1];
    if (!/^[\dd+\-\s()]+$/.test(formula)) return null;
    const text = plain(html.replace(/<\/p>\s*<hr\s*\/?>\s*<p>/g, ". ").replace(/<\/p>\s*<p>/g, " "));
    const sentences = text.replace(/\s+(?=Effect\b(?!:))/g, ". ").replace(/\.\s*\./g, ".").split(/(?<=[.!?])\s+(?=[A-Z(])/);
    const at = sentences.findIndex((sentence) => /\b(?:regains?|heals?|healing|restores?|restoring)\b/i.test(sentence) && /\d/.test(sentence));
    if (at < 0) return null;
    const healed = sentences[at];
    if (/\b(?:target|another|ally|allies|willing|creature that|drinks?|every \d+|each (?:round|turn|minute|hour)|Strikes?|temporary)\b|\b(?:Hit Points?|HP)\s+to (?!itself\b|himself\b|herself\b|themselves\b)/i.test(healed)) return null;
    // (Recheck 16's guards: not after a Strike or its last action, no damage to another, nothing more it gains — those are other families'.)
    if (sentences.some((sentence, index) => index !== at && /\b(?:Strikes?|last action|deals?|damage|temporary Hit Points|Quickened)\b/i.test(sentence)) || /\blast action\b/i.test(text)) return null;
    const requirement = /\b(?:Requirements?|Prerequisites?) (.+?)(?= Effect\b|$)/.exec(text)?.[1]?.trim() ?? null;
    // (What it needs, said anywhere up to its healing — a corpse beside it, a place, a cauldron: the GM confirms it.)
    const conditional = sentences.slice(0, at + 1).find((sentence) => /\b(?:adjacent|corpse|dead|died|within \d+ feet|helpless|unconscious|in the [A-Z]|wall|floor|cauldron|statue|area [A-Z]?\d+)\b/.test(sentence)) ?? null;
    const requires = requirement ?? conditional;
    const notes = sentences.filter((sentence, index) => index !== at && sentence !== conditional && !/^(?:Requirements?|Prerequisites?|Frequency)\b/.test(sentence) && !/^Effect:/.test(sentence)).map((sentence) => sentence.replace(/^Effect\s+/, ""));
    return {
        modelVersion: 13,
        source: { name: item.name, slug: item.system?.slug ?? null, uuid: item.uuid ?? null, type: "action" },
        rank: 1,
        traits: [...(item.system?.traits?.value ?? [])],
        activation: { time: `${item.system?.actions?.value ?? 1}`, traits: [] },
        automation: { level: "automatic" },
        targeting: { target: "self", range: null, area: null },
        trigger: { event: "use" },
        resolution: { kind: "healing", native: { healing: { components: [{ id: "0", formula: formula.replace(/\s+/g, ""), kinds: ["healing"] }], recipients: "any" } } },
        ...(requires ? { requires: requires.replace(/\.$/, ""), confirmRequires: true } : {}),
        // (Its other words — what it needs first, where — to the GMs alone, as the save assist's; the roll itself public.)
        ...(notes.length || requires ? { gmText: text, privateWords: true } : {})
    };
}

// (Saves audit, "Strike" family: an adventure creature's one-Strike activity with words no reader takes — PF2e's own Strike, rolled from the
// sheet as usual, carries the attack, MAP and degree; the module tells the GMs which Strike, whispers them the printed words, and reports the
// Strike's degree when it lands. Not with a move, more than one Strike, "instead of" its damage, a trigger, or a last-action requirement.)
const strikesOf = (actor) => {
    const items = actor?.itemTypes?.melee ?? (Array.isArray(actor?.items) ? actor.items : [...(actor?.items ?? [])]).filter((entry) => entry?.type === "melee");
    return items.map((entry) => ({ name: String(entry.name ?? ""), ranged: (entry.system?.traits?.value ?? []).some((trait) => /^(?:range|thrown)/.test(trait)) || Number(entry.system?.range?.increment ?? entry.system?.range?.max) > 0 }));
};
export function strikeAssist(item, actor = item?.actor ?? item?.parent ?? null) {
    if (item?.type !== "action" || item.system?.actionType?.value !== "action") return null;
    const html = String(item.system?.description?.value ?? "");
    const text = plain(html.replace(/<\/p>\s*<hr\s*\/?>\s*<p>/g, ". ").replace(/<\/p>\s*<p>/g, " ")).replace(/\s+/g, " ").trim();
    if (/^\s*Trigger\b|\bTrigger\b(?=\s+[A-Z])/.test(text) || /\b(?:last|previous) action\b/i.test(text)) return null;
    // (Recheck 22: someone else's Strike — an ally's reaction, "any zombies … can", a command —, a skill action or check with it (Disarm, Feint,
    // Shove), a spell through it, every creature at once, or a teleport before it: not one pending Strike of its own.)
    if (/\breactions?\b|\b(?:allies|ally|commands?|any [\w' -]+? can)\b(?=[^.]*\bStrike\b)|\[\[\/act\b|\b(?:Disarm|Feint|Feints|Shove|Trip|Grapple|Reposition|Demoralize|spells?|cast)\b|\bagainst all\b|\bnext (?:creature|time|Strike)\b|\bteleports?\b|\breappears?\b|\bemerges?\b/i.test(text)) return null;
    if (/\b(?:Strides?|Flies|Fly|Leaps?|Swims?|Climbs?|Steps?|moves?|Burrows?)\b|\b(?:two|three|four|five|six|several|multiple|up to|each|both)\b|\binstead\b|\bStrikes\b(?! (?:a|an|the) )/i.test(text)) return null;
    // (Damage it sets in place of the Strike's — "dealing 3d6+22 damage", "If the Strike hits, it deals 4d6 bludgeoning damage" — and a bonus or
    // penalty to its attack roll: PF2e's roll from the sheet wouldn't carry them.)
    const sentences = text.split(/(?<=[.!?])\s+(?=[A-Z])/);
    if (sentences.some((sentence) => /\bdeal(?:s|ing)? \d+d\d+/.test(sentence) && !/\b(?:additional|extra|also|plus|in addition)\b/.test(sentence))) return null;
    const strikes = strikesOf(actor);
    // (A Strike of the ability's own name on its sheet — Felling Throw's +25, thrown 40 feet —: that one, whatever else the text says of it.)
    const own = strikes.filter((strike) => strike.name.toLowerCase() === String(item.name ?? "").toLowerCase());
    if (!own.length && /\b(?:bonus|penalty) (?:to|on) (?:its|his|her|their|the) attack\b|\battack modifier\b/i.test(text)) return null;
    // (Healing it gains or an extra action with it — Gnaw and Chew, Snack, Consume Tattooed Flesh: the linked-HP family's, not this.)
    if (/\b(?:regains?|Hit Points|Quickened|temporary)\b/i.test(text)) return null;
    const phrases = [...text.matchAll(/\b(?:makes?|attempts?) (?:an? )?((?:[\w'-]+ ){0,3}?)Strike\b|\bStrikes (?:(?:a|an|the) [\w' -]+? )?with (?:its|his|her|their) ([\w'-]+(?: [\w'-]+){0,2}?)\b(?=[ ,.])/g)];
    if (phrases.length !== 1 || (text.match(/\bStrike\b/g) ?? []).length > 3) return null;
    // ("makes a Strike with their scythe": the weapon after it.)
    const after = phrases[0][1] !== undefined ? text.slice(phrases[0].index + phrases[0][0].length).match(/^ with (?:its|his|her|their) ([\w'-]+(?: [\w'-]+)?)/)?.[1] ?? "" : "";
    const said = `${phrases[0][1] ?? phrases[0][2] ?? ""} ${after}`.toLowerCase();
    // (Recheck 22: its attack mode, kept through to the match — "ranged", firing or a shot, thrown; "melee", reach. Both, or a name shared by a
    // melee and a ranged Strike with neither said: left manual.)
    const rangedHint = /\branged\b/.test(said) || /\b(?:fir(?:es|ing)|shoots?|shot|throws?|thrown)\b/i.test(text);
    const meleeHint = /\bmelee\b/.test(said) || /\breach\b/i.test(text);
    if (rangedHint && meleeHint && !own.length) return null;
    const mode = own.length ? null : rangedHint ? true : meleeHint ? false : null;
    const words = said.replace(/\b(?:melee|ranged|weapon|ghostly|quick|hasty|single|flaming)\b/g, " ").replace(/\s+/g, " ").trim();
    if (!strikes.length) return null;
    const fits = (strike) => mode === null || strike.ranged === mode;
    const unique = (list) => [...new Map(list.map((strike) => [`${strike.name.toLowerCase()}|${strike.ranged}`, strike])).values()];
    const named = own.length ? unique(own) : unique(strikes.filter((strike) => words && (words.includes(strike.name.toLowerCase()) || strike.name.toLowerCase().includes(words)) && fits(strike)));
    let strike = null;
    let strikeRanged = null;
    let anyStrike = false;
    if (named.length === 1) [strike, strikeRanged] = [named[0].name, named[0].ranged];
    else if (named.length > 1) return null;
    else if (words === "" && mode === true && strikes.some((each) => each.ranged)) [strike, strikeRanged] = ["ranged", true];
    else if (words === "" && mode === false && strikes.some((each) => !each.ranged)) strikeRanged = false;
    // (Recheck 22, Silencing Strike's "He makes a Strike": any of its Strikes — weapon or natural, not a spell — said so to the GM.)
    else if (words === "" && mode === null) anyStrike = true;
    else if (words === "unarmed" && unique(strikes.filter((each) => !each.ranged)).length === 1) [strike, strikeRanged] = [strikes.find((each) => !each.ranged).name, false];
    else return null;
    // (Sudden Throw's Perception check, off-guard "by the attack": before the Strike, so the GM settles it first.)
    const before = sentences.filter((sentence) => /\bOff-Guard\b/i.test(sentence) && /\b(?:by|against|to) (?:the|this) (?:attack|Strike)\b/i.test(sentence));
    return {
        builtin: "strike-activity",
        actions: Number(item.system?.actions?.value) || 1,
        strides: 0,
        strike,
        attackBonus: 0,
        damageBonus: 0,
        offGuard: false,
        requires: null,
        oncePerFight: false,
        onHit: { conditions: [], critical: null, push: null, damage: [], save: null, size: null },
        strikeAssist: true,
        ...(strikeRanged === null ? {} : { strikeRanged }),
        ...(anyStrike ? { anyStrike: true } : {}),
        ...(before.length ? { before: before.join(" ") } : {}),
        gmText: text
    };
}

// (Saves audit, "State" family: an adventure creature's stance or buff PF2e already holds as the ability's own switch — one toggleable
// RollOption whose rules wait on it, Red Ruin Stance, Sticky Poison, Arcane Cascade — played as PF2e's effect turning that switch on for the
// printed time, so it ends by itself: a stance until it's left, "for 1 minute", "until the end of its turn", "until the start of its next turn".
// Not a form (Change Shape: the user's choice, the GM's), a check, a reaction, a choice of suboptions, or a time PF2e can't keep ("until it
// moves", "its next successful Strike", a rolled number of rounds), one aimed at a chosen creature or zone, or an activity with a check. A requirement, trigger, frequency or cost it can't see: the GM confirms.)
export function nativeToggle(item) {
    const type = item?.system?.actionType?.value;
    if (item?.type !== "action" || !["action", "free"].includes(type)) return null;
    const traits = item.system?.traits?.value ?? [];
    if (traits.includes("polymorph")) return null;
    const rules = item.system?.rules ?? [];
    const toggles = rules.filter((rule) => rule?.key === "RollOption" && rule.toggleable && rule.option);
    if (toggles.length !== 1 || toggles[0].suboptions?.length) return null;
    const option = toggles[0].option;
    const waits = (rule) => JSON.stringify(rule?.predicate ?? []).includes(JSON.stringify(option));
    if (!rules.some((rule) => rule?.key !== "RollOption" && waits(rule))) return null;
    const html = String(item.system?.description?.value ?? "");
    if (/@Check\[|\[\[\/(?:r|gmr|br)\b|spells-srd\./i.test(html)) return null;
    const text = plain(html.replace(/<\/p>\s*<hr\s*\/?>\s*<p>/g, ". ").replace(/<\/p>\s*<p>/g, " ")).replace(/\s+/g, " ").trim();
    // (Not one aimed at a creature or a zone — Smite's chosen foe, Single Out, Warded Ground: PF2e's switch would apply it against everyone —
    // nor an activity with a check or Strikes of its own, Sacrificial Takedown, Chopping Frenzy.)
    if (/\b(?:designates?|chooses?|selects?) (?:one|a|an|up to|\d+)\b|\battempts?\b/i.test(text)) return null;
    // (Recheck 30: one weapon or bomb printed — "the weapon", "that bomb" — with a switch for every Strike or every bomb: manual; a choice per
    // Strike (Break Bottle's "can choose"), or endings PF2e can't see (Wolf Stance's knockout, leaving combat): manual.)
    const broad = rules.some((rule) => waits(rule) && (["strike-damage", "damage", "melee-strike-damage", "ranged-strike-damage"].some((selector) => [].concat(rule.selector ?? []).includes(selector)) || JSON.stringify(rule.predicate ?? []).includes("item:trait:bomb")));
    if (broad && /\b(?:the|that|this) (?:weapon|bomb)\b|\ba (?:weapon|bomb) (?:he|she|it|they)(?:['’]s| is| are)? (?:holding|wielding)\b/i.test(text)) return null;
    // (Recheck 31, Sappil: temporary Hit Points only "if he's wielding a melee weapon in two hands" — PF2e's rule waits on the switch alone.)
    if (text.split(/(?<=[.!?])\s+/).some((sentence) => /\btemporary (?:Hit Points|HP)\b/i.test(sentence) && /\bif\b/i.test(sentence))) return null;
    if (/\bcan choose\b|\bknocked out\b|\bno longer in combat\b|\bremains? in the stance until\b/i.test(text)) return null;
    if (/\buntil (?:it|they|he|she) moves?\b|\bends? when\b|\bnext (?:successful )?(?:[\w-]+ )?Strikes?\b|\bgoes out\b|\bdischarged\b|\bduring this (?:Stride|movement)\b/i.test(text)) return null;
    const subject = String.raw`(?:its|his|her|their|[A-Z][\w'-]+['’]s?)`;
    const stance = traits.includes("stance");
    const minutes = /\bfor (?:the next )?(\d+) minutes?\b/i.exec(text);
    const rounds = stance ? null
        : minutes ? 10 * Number(minutes[1])
        : new RegExp(String.raw`\buntil the end of ${subject} turn\b`, "i").test(text) ? 0
        : new RegExp(String.raw`\buntil the start of ${subject} next turn\b`, "i").test(text) ? 1
        : undefined;
    if (rounds === undefined) return null;
    // (Any other time named — a stance with "for 1 minute", two times — kept the GM's.)
    if ((text.match(/\b(?:for (?:the next )?\d+ (?:minutes?|rounds?)|until the (?:end|start) of)\b/gi) ?? []).length > (stance ? 0 : 1)) return null;
    const requires = /\b(?:Requirements?|Trigger|Frequency|Cost)\b/.test(text);
    return {
        builtin: "self-effect",
        actions: type === "free" ? 0 : Number(item.system?.actions?.value) || 1,
        model: { name: item.name, rounds, modifiers: [], tempHp: 0, toggle: [option] },
        damage: [], strike: null, melee: false,
        ...(stance ? { stance: true } : {}),
        nativeToggle: true,
        ...(requires ? { confirmRequires: true } : {}),
        gmText: text, privateWords: true
    };
}

// (Saves audit, "State" family: Stone Throes — "… turns her own body into solid stone like a statue and immediately becomes Petrified." — a
// card putting PF2e's Petrified on itself when the GM applies it; what happens to the creature it holds (Immobilized, the Escape DC) and how it
// ends, the GM's, from the printed words whispered to them.)
export function selfPetrify(item) {
    if (item?.type !== "action" || item.system?.actionType?.value !== "action") return null;
    const html = String(item.system?.description?.value ?? "");
    if (/@Damage\[/.test(html)) return null;
    const text = plain(html.replace(/<\/p>\s*<p>/g, " ")).replace(/\s+/g, " ").trim();
    if (!/^(?:The [\w' -]+?|[A-Z][\w'-]+(?: [A-Z][\w'-]+)?) turns (?:its|his|her|their) own body into solid stone like a statue and immediately becomes Petrified\./.test(text)) return null;
    const petrified = { damage: { mode: "none", multiplier: 0, sourceComponentIds: [] }, effects: [{ kind: "condition", slug: "petrified", value: null, duration: null }] };
    return {
        modelVersion: 13,
        source: { name: item.name, slug: item.system?.slug ?? null, uuid: item.uuid ?? null, type: "action" },
        rank: 1,
        traits: [...(item.system?.traits?.value ?? [])],
        activation: { time: `${item.system?.actions?.value ?? 1}`, traits: [] },
        automation: { level: "automatic" },
        targeting: { target: "self", range: null, area: null },
        trigger: { event: "use" },
        resolution: { kind: "check", check: { roll: "automatic", statistic: "automatic" }, sharedDamage: null, outcomes: { criticalSuccess: none(), success: petrified, failure: none(), criticalFailure: none() } },
        gmText: text, privateWords: true
    };
}
