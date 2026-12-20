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
    return areaNegates(item, html) ?? rubbleHeal(item, html) ?? healThenImmune(item, html);
}

function areaNegates(item, html) {
    const match = /All creatures within @Template\[(?:type:)?(emanation|burst)\|distance:(\d+)\](?:\{[^}]*\})? become @UUID\[Compendium\.pf2e\.conditionitems\.Item\.\w+\]\{([A-Za-z-]+)(?: (\d+))?\} for (\d+) (round|minute|hour)s? \(@Check\[(fortitude|reflex|will)\|dc:(\d+)[^\]]*\] negates\)\.?/i.exec(html);
    if (!match || plain(html).split(/(?<=\.)\s+/).filter(Boolean).length > 2) return null;
    const [, area, distance, condition, value, time, unit, statistic, dc] = match;
    const effect = { kind: "condition", slug: condition.toLowerCase(), value: value ? Number(value) : null, duration: { mode: "fixed", value: Number(time), unit: UNITS[unit.toLowerCase()], expiry: "turn-start" } };
    const outcomes = Object.fromEntries(DEGREES.map((degree) => [degree, degree.endsWith("ailure") ? { ...none(), effects: [{ ...effect }] } : none()]));
    return { ...base(item), targeting: { target: null, range: null, area: { type: area.toLowerCase(), value: Number(distance) } }, trigger: { event: "use" }, resolution: { kind: "save", check: { roll: "save", statistic, basic: false, against: { dc: "fixed", value: Number(dc) } }, sharedDamage: null, outcomes } };
}

function rubbleHeal(item, html) {
    const match = /^(?:The [\w' -]+?|It) [^.@]*?\. It recovers @Damage\[\(?([^\]]*?)\)?\[healing\]\] Hit Points\. It can only use this ability if it is (near [^.]+)\.$/i.exec(plain(html).replace(/@Damage\[(\(?[^\]]*?\)?\[healing\])\]/, "@Damage[$1]"));
    if (!match) return null;
    return { ...base(item), targeting: { target: "self", range: null, area: null }, trigger: { event: "use" }, resolution: { kind: "healing", native: { healing: { components: [{ id: "0", formula: match[1], kinds: ["healing"] }], recipients: "any" } } }, requires: `it is ${match[2]}`, confirmRequires: true };
}

function healThenImmune(item, html) {
    const match = /^(?:The [\w' -]+?|It) [^.@]*? an adjacent creature\. The target regains @Damage\[\(?([^\]]*?)\)?\[healing\]\] Hit Points, after which the target is (immune to this ability for (?:1|an?|one) (?:round|minute|hour|day))\.$/i.exec(plain(html));
    if (!match) return null;
    const outcomes = Object.fromEntries(DEGREES.map((degree) => [degree, none()]));
    outcomes.success.effects = [{ kind: "heal", formula: match[1] }];
    outcomes.criticalSuccess.effects = [{ kind: "heal", formula: match[1] }];
    return { ...base(item), targeting: { target: "1 adjacent creature", range: "touch", area: null }, trigger: { event: "use", immunity: { ...immunityDetails(`The target is ${match[2]}.`), afterHeal: true } }, resolution: { kind: "save", check: { roll: "automatic" }, sharedDamage: null, outcomes } };
}
