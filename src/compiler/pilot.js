// (2026-12-20, Astra's saves audit, its Pilot rows.) Monster abilities the compiler read as no effect, from their printed texts:
// - an area's condition a save negates — Luminous Pattern's "All creatures within 20 feet become Dazzled for 1 minute (DC 16 Will negates)";
// - healing itself only where the GM says it may — Rebuild's "It recovers 8d6 Hit Points. It can only use this ability if it is near suitable
//   rock or rubble." (the GM confirms first);
// - healing an adjacent creature, then that creature immune for a time — Medic!'s "The target regains 5d8+20 Hit Points, after which the
//   target is immune to this ability for 1 day." (the immunity only where the healing was applied).
import { immunityDetails } from "./inline.js";

const plain = (html) => String(html ?? "").replace(/@UUID\[[^\]]*\]\{([^}]*)\}/g, "$1").replace(/@Template\[[^\]]*\]\{([^}]*)\}/g, "$1").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const DEGREES = ["criticalSuccess", "success", "failure", "criticalFailure"];
const none = () => ({ damage: { mode: "none", multiplier: 0, sourceComponentIds: [] }, effects: [] });
const UNITS = { round: "rounds", minute: "minutes", hour: "hours", day: "days" };
const base = (item, actions) => ({ modelVersion: 13, source: { name: item.name, slug: item.system?.slug ?? null, uuid: item.uuid ?? null, type: "action" }, rank: 1, traits: [...(item.system?.traits?.value ?? [])], activation: { time: String(actions ?? item.system?.actions?.value ?? 1), traits: [] }, automation: { level: "automatic" } });

export function pilotReading(item) {
    if (item?.system?.actionType?.value !== "action") return null;
    const html = String(item.system?.description?.value ?? "");
    const struck = strikeBack(item, html);
    if (struck) return struck;
    return frillNextHit(item, html) ?? areaNegates(item, html) ?? rubbleHeal(item, html) ?? healThenImmune(item, html) ?? spaceBites(item, html) ?? blindingTendril(item, html) ?? croak(item, html);
}

// (Blood Draining Bites: "Each creature in the swarm's space takes 1d6 piercing plus 1d6 persistent bleed and is Drained 1. A successful DC 20
// Reflex save reduces the piercing damage by half and negates the bleed damage and drained condition." — as printed: no doubling.)
function spaceBites(item, html) {
    const match = /^Each creature in the swarm's space takes @Damage\[(\d+d\d+)\[(\w+)\],(\d+d\d+)\[bleed\]\](?:\{[^}]*\})? damage and is @UUID\[Compendium\.pf2e\.conditionitems\.Item\.\w+\]\{Drained (\d)\}\. A successful @Check\[(reflex|fortitude|will)\|dc:(\d+)\] save reduces the \2 damage by half and negates the bleed damage and drained condition\.$/i.exec(plain(html.replace(/@UUID\[([^\]]*)\]\{([^}]*)\}/g, "@UUID[$1]{$2}")).replace(/^/, "")) ?? /Each creature in the swarm's space takes @Damage\[(\d+d\d+)\[(\w+)\],(\d+d\d+)\[bleed\]\](?:\{[^}]*\})? damage and is @UUID\[Compendium\.pf2e\.conditionitems\.Item\.\w+\]\{Drained (\d)\}\. A successful @Check\[(reflex|fortitude|will)\|dc:(\d+)\] save reduces the \2 damage by half and negates the bleed damage and drained condition\./i.exec(html);
    if (!match) return null;
    const [, dice, type, bleed, drained, statistic, dc] = match;
    const shared = { rollOnce: true, components: [{ id: "0", formula: `${dice}[${type}]`, type: null, category: null }, { id: "1", formula: `${bleed}[persistent,bleed]`, type: null, category: null }] };
    const passed = { damage: { mode: "shared", multiplier: 0.5, sourceComponentIds: ["0"] }, effects: [] };
    const failed = () => ({ damage: { mode: "shared", multiplier: 1, sourceComponentIds: ["0", "1"] }, effects: [{ kind: "condition", slug: "drained", value: Number(drained), duration: null }] });
    return { ...base(item), targeting: { target: "each creature in its space", range: null, area: null, inSpace: true }, trigger: { event: "use" }, resolution: { kind: "save", check: { roll: "save", statistic, basic: false, against: { dc: "fixed", value: Number(dc) } }, sharedDamage: shared, outcomes: { criticalSuccess: passed, success: { ...passed }, failure: failed(), criticalFailure: failed() } } };
}

// (Umbral Veil: "blinding them for 1 round (DC 23 Will negates). On a critical failure, they're blind for 1 minute. Creatures with greater
// darkvision are immune to this ability." — after its last action was a successful melee Strike: the GM's; greater darkvision a reminder.)
function blindingTendril(item, html) {
    const text = plain(html);
    const match = /Requirements? (The [\w' -]+?'s last action was a successful melee Strike) Effect [^.@]*?blinding (?:them|it) for (\d+) (round|minute)s? \(@Check\[(will|fortitude|reflex)\|dc:(\d+)\] negates\)\. On a critical failure, (?:they're|it's) blind(?:ed)? for (\d+) (round|minute)s?\. (Creatures with greater darkvision are immune to this ability)\.$/i.exec(text);
    if (!match) return null;
    const [, requires, time, unit, statistic, dc, critTime, critUnit, immune] = match;
    const blind = (value, u) => ({ kind: "condition", slug: "blinded", value: null, duration: { mode: "fixed", value: Number(value), unit: UNITS[u.toLowerCase()], expiry: "turn-start" } });
    return { ...base(item), targeting: { target: "the creature the Strike hits", range: null, area: null }, trigger: { event: "use", followUp: { strike: null, melee: true, on: ["success", "criticalSuccess"], strict: true } }, requires, immuneSense: "greater-darkvision", resolution: { kind: "save", check: { roll: "save", statistic, basic: false, against: { dc: "fixed", value: Number(dc) } }, sharedDamage: null, outcomes: { criticalSuccess: none(), success: none(), failure: { ...none(), effects: [blind(time, unit)] }, criticalFailure: { ...none(), effects: [blind(critTime, critUnit)], manualInstructions: [] } } }, notes: [`${immune}: they're left off the card.`], showNotes: true };
}

// (Destructive Croak: "deals 4d6 sonic damage to any non-boggard within a 15-foot emanation. Any creature with the frightened condition takes
// additional sonic damage equal to twice the value of its frightened condition." — no save: one roll for all; the frightened extra each
// creature's own; boggards left out by the GM.)
function croak(item, html) {
    const match = /deals @Damage\[(\d+d\d+)\[(\w+)\][^\]]*\] damage to any non-([\w-]+) within a @Template\[(?:type:)?(emanation|burst)\|distance:(\d+)\]\. Any creature with the frightened condition takes additional \2 damage equal to twice the value of its frightened condition\./i.exec(html);
    if (!match) return null;
    const [, dice, type, kin, area, distance] = match;
    const hit = { damage: { mode: "shared", multiplier: 1, sourceComponentIds: ["0"] }, effects: [], extraByCondition: { slug: "frightened", times: 2, type } };
    const recharge = /\[\[\/gmr (\d+d\d+) #Recharge/i.exec(html)?.[1];
    return { ...base(item), targeting: { target: null, range: null, area: { type: area.toLowerCase(), value: Number(distance) }, around: true }, trigger: { event: "use", ...(recharge ? { recharge: { formula: recharge, unit: "rounds" } } : {}) }, resolution: { kind: "save", check: { roll: "automatic" }, sharedDamage: { rollOnce: true, components: [{ id: "0", formula: `${dice}[${type}]`, type: null, category: null }] }, outcomes: { criticalSuccess: hit, success: { ...hit }, failure: { ...hit }, criticalFailure: { ...hit } } }, exceptTrait: kin.toLowerCase(), showNotes: true, notes: [`Not ${kin}s: they're left off the card.`, `A frightened creature takes ${type} damage equal to twice its frightened value besides.`] };
}

function areaNegates(item, html) {
    const match = /All creatures within @Template\[(?:type:)?(emanation|burst)\|distance:(\d+)\](?:\{[^}]*\})? become @UUID\[Compendium\.pf2e\.conditionitems\.Item\.\w+\]\{([A-Za-z-]+)(?: (\d+))?\} for (\d+) (round|minute|hour)s? \(@Check\[(fortitude|reflex|will)\|dc:(\d+)[^\]]*\] negates\)\.?/i.exec(html);
    if (!match || plain(html).split(/(?<=\.)\s+/).filter(Boolean).length > 2) return null;
    const [, area, distance, condition, value, time, unit, statistic, dc] = match;
    const effect = { kind: "condition", slug: condition.toLowerCase(), value: value ? Number(value) : null, duration: { mode: "fixed", value: Number(time), unit: UNITS[unit.toLowerCase()], expiry: "turn-start" } };
    const outcomes = Object.fromEntries(DEGREES.map((degree) => [degree, degree.endsWith("ailure") ? { ...none(), effects: [{ ...effect }] } : none()]));
    return { ...base(item), targeting: { target: null, range: null, area: { type: area.toLowerCase(), value: Number(distance) }, around: true }, trigger: { event: "use" }, resolution: { kind: "save", check: { roll: "save", statistic, basic: false, against: { dc: "fixed", value: Number(dc) } }, sharedDamage: null, outcomes } };
}

function rubbleHeal(item, html) {
    const match = /^(?:The [\w' -]+?|It) [^.@]*?\. It recovers @Damage\[\(?([^\]]*?)\)?\[healing\]\] Hit Points\. It can only use this ability if it is (near [^.]+)\.$/i.exec(plain(html));
    if (!match) return null;
    return { ...base(item), targeting: { target: "self", range: null, area: null }, trigger: { event: "use" }, resolution: { kind: "healing", native: { healing: { components: [{ id: "0", formula: match[1], kinds: ["healing"] }], recipients: "any" } } }, requires: `it is ${match[2]}`, confirmRequires: true };
}

function healThenImmune(item, html) {
    const match = /^(?:The [\w' -]+?|It) [^.@]*? an adjacent creature\. The target regains @Damage\[\(?([^\]]*?)\)?\[healing\]\] Hit Points, after which the target is (immune to this ability for (?:1|an?|one) (?:round|minute|hour|day))\.$/i.exec(plain(html));
    if (!match) return null;
    const outcomes = Object.fromEntries(DEGREES.map((degree) => [degree, none()]));
    outcomes.success.effects = [{ kind: "heal", formula: match[1] }];
    outcomes.criticalSuccess.effects = [{ kind: "heal", formula: match[1] }];
    return { ...base(item), targeting: { target: "1 adjacent creature", range: "touch", area: null, adjacent: true }, trigger: { event: "use", immunity: { ...immunityDetails(`The target is ${match[2]}.`), afterHeal: true } }, resolution: { kind: "save", check: { roll: "automatic" }, sharedDamage: null, outcomes } };
}

// (A reaction's Effect, read as an action by reactionByEffect: Slime Squirt's "The attacking creature takes 2d10 acid damage." — no save, one roll;
// Internal Furnace's "The triggering creature takes 5d8 persistent fire damage (DC 37 Reflex save to negate)." — all or nothing.)
function strikeBack(item, html) {
    const match = /^<p>The (?:attacking|triggering) creature takes @Damage\[(\d+d\d+(?:\+\d+)?)\[(persistent,)?(\w+)\]\] damage(?: \(@Check\[(fortitude|reflex|will)\|dc:(\d+)[^\]]*\] save to negate\))?\.<\/p>$/i.exec(html.trim());
    if (!match) return null;
    const [, dice, persistent, type, statistic, dc] = match;
    const shared = { rollOnce: true, components: [{ id: "0", formula: `${dice}[${persistent ? "persistent," : ""}${type}]`, type: null, category: null }] };
    const hit = () => ({ damage: { mode: "shared", multiplier: 1, sourceComponentIds: ["0"] }, effects: [] });
    const check = statistic ? { roll: "save", statistic, basic: false, against: { dc: "fixed", value: Number(dc) } } : { roll: "automatic" };
    const outcomes = statistic ? { criticalSuccess: none(), success: none(), failure: hit(), criticalFailure: hit() } : { criticalSuccess: hit(), success: hit(), failure: hit(), criticalFailure: hit() };
    return { ...base(item), targeting: { target: "the triggering creature", range: null, area: null }, trigger: { event: "use" }, resolution: { kind: "save", check, sharedDamage: shared, outcomes } };
}

// (Lizard Frill: "Requirements The spellskein is folded into its lizard shape. Effect … The first creature hit by its sharp edge Strike before the
// start of its next turn must succeed on a DC 14 Will save or become Frightened 1 (Frightened 2 on a critical failure)." — armed now; the save
// card comes with that first hit.)
function frillNextHit(item, html) {
    const text = plain(html);
    const match = /^Requirements? (The [\w' -]+? is [^.]+?) Effect [^.]*\. The first creature hit by its ([\w' -]+?) Strike before the start of its next turn must succeed on a @Check\[(will|fortitude|reflex)\|dc:(\d+)\] save or become (\w+) (\d) \(\5 (\d) on a critical failure\)\.$/i.exec(text);
    if (!match) return null;
    const [, requires, strike, statistic, dc, condition, value, critValue] = match;
    const cond = (v) => ({ kind: "condition", slug: condition.toLowerCase(), value: Number(v), duration: null });
    return { ...base(item), targeting: { target: "the creature the Strike hits", range: null, area: null }, trigger: { event: "use", nextHit: { strike: strike.toLowerCase(), until: "own-turn-start" } }, requires, resolution: { kind: "save", check: { roll: "save", statistic, basic: false, against: { dc: "fixed", value: Number(dc) } }, sharedDamage: null, outcomes: { criticalSuccess: none(), success: none(), failure: { ...none(), effects: [cond(value)] }, criticalFailure: { ...none(), effects: [cond(critValue)] } } } };
}
