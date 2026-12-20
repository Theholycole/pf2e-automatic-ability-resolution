// (2026-12-20, Astra's saves audit, its "Save assist" family.) An action whose one printed save no reading plays — "The target must attempt a
// DC 24 Will save to resist the invitation. On a failed save, roll 1d6 …" — offered as that save at its use: each creature rolls on the card,
// its degree shown with the printed results for that degree; what follows (a table, a choice, an effect that lasts) the GM applies by hand.
// Only one save (the same statistic and DC however often it's named), no damage of its own.
const plain = (html) => String(html ?? "").replace(/@UUID\[[^\]]*\]\{([^}]*)\}/g, "$1").replace(/@Check\[(\w+)\|dc:(\d+)[^\]]*\](?:\{([^}]*)\})?/g, (_, stat, dc, label) => label ?? `DC ${dc} ${stat[0].toUpperCase()}${stat.slice(1)}`).replace(/\[\[\/gmr ([^\]#]+?)\s*(?:#[^\]]*)?\]\](?:\{([^}]*)\})?/g, (_, formula, label) => label ?? formula).replace(/@Template\[(?:type:)?(\w+)\|distance:(\d+)[^\]]*\](?:\{([^}]*)\})?/g, (_, type, distance, label) => label ?? `${distance}-foot ${type}`).replace(/@\w+\[[^\]]*\](?:\{([^}]*)\})?/g, (_, label) => label ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const DEGREES = ["criticalSuccess", "success", "failure", "criticalFailure"];
// (Only these, by name, applied by the card: "must succeed at a DC 21 Will save or become Sickened 1 (Sickened 2 on a critical failure)".)
const CONDITIONS = new Set(["blinded", "clumsy", "confused", "dazzled", "deafened", "doomed", "drained", "enfeebled", "fascinated", "fatigued", "flat-footed", "frightened", "off-guard", "sickened", "slowed", "stunned", "stupefied"]);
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
    const result = saveAssistInner(item);
    if (result && globalThis.process?.env?.SA_LOG) console.error("SA", item?.name);
    return result;
}
function saveAssistInner(item) {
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
    if (/\b(?:Strikes?|hits?|flurry)\b|\b(?:Strides?|Steps?|Fly|Flies|Swims?|Burrows?|moved?|moves|pushed|pulled|Shoved?|Trample[ds]?|teleport(?:s|ed)?|knocked|Grab(?:bed)?|Restrained|swallowed|Engulf(?:ed)?|struck|damage|Immobilized|suffocat\w*|Speed|Escapes?|adjacent|wraps?|swap\w*|unwilling)\b|\bHit Points\b|\bHP\b|\btemporary\b/i.test(about)) return null;
    const said = [asked, ...sentences.filter((sentence) => sentence !== asked).filter((sentence) => /\b(?:critical(?:ly)? (?:success|failure|succeeds?|fails?)|succe(?:ss|eds?|ssful)|fail(?:s|ed|ure)?|negates?|resists?|unaffected|Otherwise)\b/i.test(sentence))].slice(0, 4);
    // (Explicit degrees in one plain sentence, nothing else in its words that changes a creature: applied by the card.)
    const outcomes = Object.fromEntries(DEGREES.map((degree) => [degree, none()]));
    // (Its recharge — "can't Flick Oil for 1d4 rounds" — is the card's own, not another effect.)
    const recharge = /\[\[\/gmr (\d+d\d+) #Recharge/i.exec(html)?.[1] ?? /\bcan't [^.<]*? for \[\[\/gmr (\d+d\d+)[^\]]*\]\]/i.exec(html)?.[1] ?? null;
    const others = sentences.filter((sentence) => sentence !== asked && !(recharge && /\bcan't [^.]*?(?:again )?for \d+d\d+ rounds\b/i.test(sentence)));
    const shaped = SHAPES.map((shape) => shape.exec(asked)).find(Boolean);
    const failed = shaped && conditionsOf(shaped[1], shaped[2], shaped[3] ?? "");
    const worse = shaped && (shaped[4] ? conditionsOf(shaped[4], shaped[2], shaped[3] ?? "") : failed);
    const applied = Boolean(failed && worse && !others.some((sentence) => /\b(?:immune|can't|cannot|unable|instead|until|curse|Blinded|Clumsy|Confused|Dazzled|Deafened|Doomed|Drained|Enfeebled|Fascinated|Fatigued|Frightened|Sickened|Slowed|Stunned|Stupefied|Grabbed|Prone|Restrained|Quickened|AC|bonus|penalty|damage)\b/.test(sentence)));
    if (applied) { outcomes.failure.effects = failed; outcomes.criticalFailure.effects = worse; }
    const notes = applied ? [] : [`The GM applies its results by hand${said.length ? ":" : "."}`, ...said];
    const area = /@Template\[(?:type:)?(emanation|burst|cone|line)\|distance:(\d+)/i.exec(html);
    const range = /\bwithin (\d+) feet\b/i.exec(text)?.[1];
    return {
        modelVersion: 13,
        source: { name: item.name, slug: item.system?.slug ?? null, uuid: item.uuid ?? null, type: "action" },
        rank: 1,
        traits: [...(item.system?.traits?.value ?? [])],
        activation: { time: item.system?.actionType?.value === "action" ? `${item.system?.actions?.value ?? 1}` : item.system.actionType.value, traits: [] },
        automation: { level: applied ? "automatic" : "assisted" },
        targeting: { target: area ? null : /\b(?:each|all|any)\b[^.]*?\bcreatures?\b|\bcreatures\b/i.test(asked) ? "each creature it names" : "1 creature", range: !area && range ? `${range} feet` : null, area: area ? { type: area[1].toLowerCase(), value: Number(area[2]) } : null },
        trigger: { event: "use", ...(recharge ? { recharge: { formula: recharge, unit: "rounds" } } : {}) },
        resolution: { kind: "save", check: { roll: "save", statistic, basic, against: { dc: "fixed", value: dc } }, sharedDamage: null, outcomes },
        notes,
        showNotes: !applied,
        assist: !applied
    };
}
