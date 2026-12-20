// (2026-12-20, Astra's save-card audit: an ability whose second roll depends on the first, or stands beside it — read before as one save
// with every effect on that one roll.) After the ordinary reading, the plan's rows are rearranged for these shapes:
//  - a failed save that leads to a second save against damage ("On a failure, they fall into the water, whereupon they must succeed at a basic
//    Fortitude save against 4d10+22 cold damage"): the damage moved to a follow-up save on those rows;
//  - a second save for a condition named inside a degree ("becomes grabbed and must make a Fortitude save or fall prone"): that condition
//    moved to a follow-up save on those rows; Escape DCs as the degrees say;
//  - a delayed save at the source's next turn for the creatures that failed ("At the beginning of the linnorm's next turn, each creature that
//    failed the Reflex save must succeed at a Fortitude save or become drained 1"): a note Effect on those rows with delayedSave, the save
//    rolled then (scripts/recurring.js); a save named that isn't this ability's own, a GM's yes first;
//  - an independent second save beside the first (Roar's Will for fear, Exploding Jar's Reflex for the glass): a follow-up on every row,
//    each with its own damage component;
//  - an extra effect only when the trigger was an open flame (Pungent Cloud): two ways on a modes card.
// → the plan rearranged, or the plan as it was.

const plain = (html) => String(html ?? "").replace(/@(?:UUID|Compendium)\[[^\]]*\]\{([^}]*)\}/g, "$1").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
const clone = (value) => JSON.parse(JSON.stringify(value));
const DEGREES = ["criticalSuccess", "success", "failure", "criticalFailure"];
const FAILED = ["failure", "criticalFailure"];
const noDamage = () => ({ mode: "none", multiplier: 0, sourceComponentIds: [] });
const none = () => ({ damage: noDamage(), effects: [] });
const saveCheck = (statistic, dc, basic = false) => ({ roll: "save", statistic: statistic.toLowerCase(), basic, against: { dc: "fixed", value: Number(dc) } });
const BASIC = { criticalSuccess: 0, success: 0.5, failure: 1, criticalFailure: 2 };
const basicRows = (ids) => Object.fromEntries(DEGREES.map((degree) => [degree, { damage: BASIC[degree] ? { mode: "shared", multiplier: BASIC[degree], sourceComponentIds: ids } : { mode: "shared", multiplier: 0, sourceComponentIds: [] }, effects: [] }]));
// (Astra's first review: each stage rolls only its own dice — a pool of just these components.)
const pool = (plan, ids) => { const all = plan.resolution.sharedDamage; const components = (all?.components ?? []).filter((component) => ids.includes(component.id)); return components.length ? { ...clone(all), components: clone(components) } : null; };
// The traits a @Check names ("traits:poison"), the ones bonuses key on.
const checkTraits = (tail) => (/traits:([^|\]]+)/.exec(tail ?? "")?.[1] ?? "").split(",").map((trait) => trait.trim()).filter((trait) => ["poison", "disease", "fear", "mental", "emotion", "curse", "death", "magical", "auditory", "visual"].includes(trait));
const CHECK = (statistic) => new RegExp(`@Check\\[${statistic}\\|dc:(\\d+)([^\\]]*)\\]`, "i");

// Conditions in a degree's words: "Frightened 2", "Deafened for 1d6 rounds", "Deafened for 1 round".
const CONDITIONS = ["frightened", "deafened", "blinded", "dazzled", "sickened", "stunned", "slowed", "stupefied", "enfeebled", "clumsy", "drained", "fatigued", "prone", "grabbed", "immobilized", "paralyzed", "confused", "fascinated", "off-guard"];
function conditionsIn(html) {
    const found = [];
    const text = String(html ?? "").replace(/@UUID\[[^\]]*\]\{([^}]*)\}/g, "$1").replace(/\[\[\/gmr (\d+d\d+)[^\]]*\]\]\{[^}]*\}/g, "$1 rounds");
    for (const match of text.matchAll(new RegExp(`\\b(${CONDITIONS.join("|")})(?: (\\d+))?(?: for (\\d+d\\d+|\\d+) rounds?)?`, "gi"))) {
        const [, name, value, rounds] = match;
        const duration = rounds ? (/d/.test(rounds) ? { mode: "fixed", value: 1, valueRoll: rounds, unit: "rounds", expiry: "turn-start" } : { mode: "fixed", value: Number(rounds), unit: "rounds", expiry: "turn-start" }) : null;
        found.push({ kind: "condition", slug: name.toLowerCase(), value: value ? Number(value) : null, duration });
    }
    return found;
}
// The degree paragraphs after the ability's own text: { criticalSuccess: html, … }.
function degreeParagraphs(html) {
    const out = {};
    for (const [degree, label] of [["criticalSuccess", "Critical Success"], ["success", "Success"], ["failure", "Failure"], ["criticalFailure", "Critical Failure"]]) {
        const match = new RegExp(`<strong>${label}</strong>([\\s\\S]*?)</p>`).exec(html);
        if (match) out[degree] = match[1];
    }
    return out;
}

export function multiSave(item, plan, actor = null) {
    const html = String(item?.system?.description?.value ?? "");
    const resolution = plan?.resolution;
    if (!resolution?.outcomes || resolution.kind !== "save" || !resolution.check) return plan;
    plan = asFailure(html, plan) ?? plan;
    const own = resolution.check.statistic;
    for (const read of [fallIntoDamage, conditionThenSave, delayedSave, besideSave, byOpenFlame, typeChoice, dcByLight, dcByUse, chainBolt]) {
        const next = read(html, plan, own, actor);
        if (next) return withPurposes(next);
    }
    return plan;
}

const modesOf = (plan, modes) => ({ builtin: "modes", actions: Number(plan.activation?.time) || 1, trigger: plan.trigger, modes });
const withDC = (plan, dc) => { const next = clone(plan); next.resolution.check = { ...next.resolution.check, against: { dc: "fixed", value: Number(dc) } }; return next; };

// (Saves audit, Light Reflection: "Critical Failure As failure, but the persistent fire damage is 5d6" — the failure's full damage kept, its
// persistent damage swapped; the compiler had dropped the full damage.)
function asFailure(html, plan) {
    const critical = degreeParagraphs(html).criticalFailure;
    if (!critical || !/^As failure, but/i.test(plain(critical))) return null;
    const failure = plan.resolution.outcomes.failure?.damage;
    const row = plan.resolution.outcomes.criticalFailure;
    if (failure?.mode !== "mixed" || row?.damage?.mode !== "formulas") return null;
    const next = clone(plan);
    next.resolution.outcomes.criticalFailure.damage = { mode: "mixed", shared: clone(failure.shared), formulas: clone(row.damage.formulas), rollScope: row.damage.rollScope ?? "outcome" };
    return next;
}

// (Saves audit, Ekriathe's Breath: "chooses one of the following damage types … which also affects the type of … save" — a way for each,
// rolling only its own dice against its own save. Ways review: the printed check's traits on the check itself — what the GM's roll and the
// owner's companion both read —, and "a 60-foot line or a 30-foot cone" chosen with it.)
const printedTraits = (tail) => (/traits:([^|\]]+)/.exec(tail ?? "")?.[1] ?? "").split(",").map((trait) => trait.trim()).filter(Boolean);
const templates = (html) => [...String(html).matchAll(/@Template\[(?:type:)?(\w+)\|distance:(\d+)\]/g)].map(([, type, value]) => ({ type, value: Number(value) }));
const areaWords = (area) => `${area.value}-foot ${area.type}`;
function typeChoice(html, plan) {
    if (!/chooses? one of the following damage types/i.test(plain(html))) return null;
    const found = [...html.matchAll(/@Damage\[([^\]|]*?\[(\w+)\])[^\]]*\]\s*\(@Check\[(\w+)\|dc:(\d+)([^\]]*)\]\)/g)];
    if (found.length < 2) return null;
    const shapes = /chooses whether this affects a @Template/i.test(html) ? templates(html.slice(0, html.indexOf(found[0][0]))) : [];
    const areas = shapes.length > 1 ? shapes : [plan.targeting?.area ?? null];
    const modes = [];
    for (const area of areas) for (const [, formula, type, statistic, dc, tail] of found) {
        const next = clone(plan);
        const traits = printedTraits(tail);
        next.resolution.check = { ...saveCheck(statistic, dc, /\|basic/.test(tail)), ...(traits.length ? { traits } : {}) };
        next.resolution.sharedDamage = { rollOnce: true, components: [{ id: "0", formula, type: null, category: null }] };
        next.resolution.outcomes = basicRows(["0"]);
        next.traits = [...new Set([...(plan.traits ?? []), ...traits])];
        if (area) next.targeting = { ...(next.targeting ?? {}), area: { type: area.type, value: area.value } };
        modes.push({ name: `${type[0].toUpperCase()}${type.slice(1)}${areas.length > 1 ? `, ${areaWords(area)}` : ""} (${statistic[0].toUpperCase()}${statistic.slice(1)})`, plan: next });
    }
    return modesOf(plan, modes);
}

// (Saves audit, Light Reflection: "DC 31 … if … in dim light, DC 33 … if it's in bright light" — the GM picks the light where the defender
// is (it can't be used in darkness); ways review: "The size of the cone reduces to … 15" at 8 or fewer squares — that size a way of its own.)
function dcByLight(html, plan, own) {
    const dim = new RegExp(`@Check\\[${own}\\|dc:(\\d+)[^\\]]*\\][^.@]*?dim light`, "i").exec(html);
    const bright = new RegExp(`@Check\\[${own}\\|dc:(\\d+)[^\\]]*\\][^.@]*?bright light`, "i").exec(html);
    if (!dim || !bright || dim[1] === bright[1]) return null;
    const shrink = /size of the cone reduces to a @Template\[(?:type:)?cone\|distance:(\d+)\] when the [^.]*?reduced to (\d+) or fewer squares/i.exec(html);
    const sizes = [{ area: plan.targeting?.area ?? null, words: "" }, ...(shrink ? [{ area: { type: "cone", value: Number(shrink[1]) }, words: `, ${shrink[1]}-foot cone (${shrink[2]} or fewer squares)` }] : [])];
    const modes = [];
    for (const size of sizes) for (const [light, dc] of [["dim", dim[1]], ["bright", bright[1]]]) {
        const next = withDC(plan, dc);
        if (size.area) next.targeting = { ...(next.targeting ?? {}), area: size.area };
        modes.push({ name: `Defender in ${light} light${size.words} (DC ${dc})`, plan: next });
    }
    return { ...modesOf(plan, modes), notes: ["It can't be used in darkness."], showNotes: true };
}

// (Saves audit, Heat Beam: "The second and third time … in the same round, the DC lowers to 16 or 12" — the GM picks which use this is.)
function dcByUse(html, plan, own) {
    const match = new RegExp(`second and third time [^.]*?the DC lowers to @Check\\[${own}\\|dc:(\\d+)[^\\]]*\\] or @Check\\[${own}\\|dc:(\\d+)`, "i").exec(html);
    if (!match) return null;
    const first = plan.resolution.check.against?.value;
    // (Recheck 12: "targets a living creature within 30 feet" — one, living, in reach: held to on use and on a target change.)
    const one = /\btargets an? (living )?creature within (\d+) feet\b/i.exec(html);
    if (one) plan = { ...plan, recipient: { count: 1, living: Boolean(one[1]), within: Number(one[2]) } };
    return { byUse: true, ...(plan.recipient ? { recipient: plan.recipient } : {}), ...modesOf(plan, [{ name: `First use this round (DC ${first})`, plan: withDC(plan, first) }, { name: `Second use this round (DC ${match[1]})`, plan: withDC(plan, match[1]) }, { name: `Third use this round (DC ${match[2]})`, plan: withDC(plan, match[2]) }]) };
}

// "On a failure, they fall into the freezing water, whereupon they must succeed at a basic @Check[fortitude|dc:30] save against @Damage[…] damage."
function fallIntoDamage(html, plan, own) {
    const match = /On a failure, ([^.]*?), (?:whereupon|and then|then) they must succeed at a basic @Check\[(\w+)\|dc:(\d+)[^\]]*\] save against @Damage\[/i.exec(html);
    const components = plan.resolution.sharedDamage?.components ?? [];
    if (!match || components.length !== 1 || match[2].toLowerCase() === own) return null;
    const next = clone(plan);
    const what = plain(match[1]).replace(/^they (\w+)/i, (_all, verb) => `{target} ${verb}s`);
    const worse = /On a critical failure, ([^.]*\.)/i.exec(plain(html))?.[1] ?? null;
    for (const degree of FAILED) {
        const row = next.resolution.outcomes[degree];
        row.damage = noDamage();
        row.manualInstructions = [`${what}.`, ...(degree === "criticalFailure" && worse ? [worse.replace(/^the creature /i, "{target} ")] : []), ...(row.manualInstructions ?? [])];
        row.followUps = [...(row.followUps ?? []), { kind: "save", check: saveCheck(match[2], match[3], true), sharedDamage: pool(plan, [components[0].id]), outcomes: basicRows([components[0].id]) }];
    }
    for (const degree of ["criticalSuccess", "success"]) next.resolution.outcomes[degree].damage = noDamage();
    next.resolution.sharedDamage = null;
    return next;
}

// "The target becomes grabbed and must make a @Check[fortitude|dc:33] save or fall Prone. … The DC to Escape increases to 36." (Tendril
// Entanglement.) The condition after "or" moved to a follow-up save; grabbed lasts until it Escapes, at each degree's DC; a constrict on a
// failed Escape, the GM's note — not damage now.
function conditionThenSave(html, plan, own) {
    const paragraphs = degreeParagraphs(html);
    const failure = paragraphs.failure ?? "";
    const match = /must make a @Check\[(\w+)\|dc:(\d+)[^\]]*\](?: save)? or (?:fall|become|be) @UUID\[[^\]]*\]\{(\w+)\}/i.exec(failure);
    if (!match || match[1].toLowerCase() === own) return null;
    const slug = match[3].toLowerCase();
    const next = clone(plan);
    const follow = { kind: "save", check: saveCheck(match[1], match[2]), outcomes: { criticalSuccess: none(), success: none(), failure: { ...none(), effects: [{ kind: "condition", slug, value: null, duration: null }] }, criticalFailure: { ...none(), effects: [{ kind: "condition", slug, value: null, duration: null }] } } };
    const escapeAt = {
        success: Number(/Escape[^.]*?DC (\d+)/i.exec(plain(paragraphs.success ?? ""))?.[1]) || null,
        failure: Number(/DC to Escape increases to (\d+)/i.exec(plain(failure))?.[1]) || null,
        criticalFailure: Number(/DC to Escape increases to (\d+)/i.exec(plain(paragraphs.criticalFailure ?? ""))?.[1]) || null
    };
    // (The failure's "If the target cannot breathe in water, they begin to suffocate": the GM's to judge — kept, whatever the prone save.)
    const suffocate = /If the target cannot breathe [^.]*?, they begin to suffocate\./i.test(plain(failure)) ? "If {target} can't breathe in water, it begins to suffocate." : null;
    const constrict = /constricts, dealing @Damage\[([^\]]+\][^\]]*)\]/i.exec(paragraphs.success ?? "")?.[1] ?? null;
    for (const degree of ["success", ...FAILED]) {
        const row = next.resolution.outcomes[degree];
        row.effects = row.effects.filter((effect) => effect.slug !== slug).map((effect) => (effect.slug === "grabbed" && escapeAt[degree] ? { ...effect, duration: { mode: "until-escape", escape: { dc: escapeAt[degree] } } } : effect));
        if (constrict) {
            row.damage = noDamage();
            row.manualInstructions = [...(row.manualInstructions ?? []), `The first time {target} fails to Escape each round, it's constricted: ${constrict.replace(/\[(\w+)\]$/, " $1")} damage.`];
        }
        if (FAILED.includes(degree)) {
            row.followUps = [...(row.followUps ?? []), clone(follow)];
            if (suffocate) row.manualInstructions = [...(row.manualInstructions ?? []), suffocate];
        }
    }
    return next;
}

// "At the beginning of the linnorm's next turn, each creature that failed the Reflex save must succeed at a @Check[fortitude|dc:40] save or
// become Drained 1 (Drained 2 on a critical failure)."
function delayedSave(html, plan, own) {
    const match = /At the (?:beginning|start) of [^.,]*?next turn, (?:each creature that|those who) failed the (?:[\w' ]+?['’]s )?(\w+) save must succeed at a @Check\[(\w+)\|dc:(\d+)[^\]]*\](?: save)? or (?:become|gain) @UUID\[[^\]]*\]\{(\w+) (\d+)\}(?: \(@UUID\[[^\]]*\]\{\w+ (\d+)\} on a critical failure\))?/i.exec(html);
    if (!match) return null;
    const [, named, statistic, dc, condition, value, worse] = match;
    const slug = condition.toLowerCase();
    const next = clone(plan);
    const mismatch = named.toLowerCase() !== own;
    const label = `${plan.source?.name ?? "It"}: ${statistic} save at the start of its source's next turn`;
    const traits = ["poison", "disease", "curse", "death"].filter((trait) => (plan.traits ?? []).includes(trait) && new RegExp(trait === "poison" ? "poison" : trait, "i").test(plain(html.slice(html.indexOf(match[0]), html.indexOf(match[0]) + match[0].length + 120))));
    const delayed = { save: statistic.toLowerCase(), dc: Number(dc), ...(traits.length ? { traits } : {}), conditions: { failure: { slug, value: Number(value) }, criticalFailure: { slug, value: Number(worse ?? value) } }, ...(mismatch ? { gate: `the GM confirms it qualifies: the text names a failed ${named} save, but this save was ${own}` } : {}) };
    for (const degree of DEGREES) {
        const row = next.resolution.outcomes[degree];
        row.effects = row.effects.filter((effect) => effect.slug !== slug);
        if (FAILED.includes(degree)) row.noteEffects = [...(row.noteEffects ?? []), { label, text: `At the start of its source's next turn: a DC ${dc} ${statistic} save or ${condition} ${value}${worse ? ` (${condition} ${worse} on a critical failure)` : ""}.`, duration: null, delayedSave: delayed }];
    }
    if (mismatch) next.notes = [...(next.notes ?? []), `Its text names a failed ${named} save for the later ${statistic} save, but its own save is ${own}: the GM confirms each creature first.`];
    return next;
}

// "take @Damage[6d6[sonic]] damage (@Check[fortitude|dc:29|basic] save) and must attempt a @Check[will|dc:29] save." + degree paragraphs
// (Roar); "take @Damage[2[sonic]] damage and must succeed at a @Check[fortitude|dc:17] save or be Deafened for 1 round. In addition, …
// taking @Damage[(1d4+2)[piercing]] damage (@Check[reflex|dc:20|basic])" (Exploding Jar).
function besideSave(html, plan, own) {
    const components = plan.resolution.sharedDamage?.components ?? [];
    const roar = /\(@Check\[(\w+)\|dc:(\d+)\|basic[^\]]*\] save\) and must attempt a @Check\[(\w+)\|dc:(\d+)[^\]]*\] save\./i.exec(html);
    if (roar && roar[1].toLowerCase() === own && roar[3].toLowerCase() !== own) {
        const paragraphs = degreeParagraphs(html);
        if (!Object.keys(paragraphs).length) return null;
        const outcomes = Object.fromEntries(DEGREES.map((degree) => [degree, { ...none(), effects: conditionsIn(paragraphs[degree]) }]));
        const next = clone(plan);
        next.resolution.check = saveCheck(roar[1], roar[2], true);
        const basic = basicRows(components.map((component) => component.id));
        for (const degree of DEGREES) {
            const row = next.resolution.outcomes[degree];
            row.effects = [];
            row.damage = basic[degree].damage;
            row.followUps = [{ kind: "save", check: saveCheck(roar[3], roar[4]), sharedDamage: null, outcomes: clone(outcomes) }];
        }
        return next;
    }
    const jar = /take @Damage\[[^\]]+\]\] damage and must succeed at a @Check\[(\w+)\|dc:(\d+)[^\]]*\] save or be @UUID\[[^\]]*\]\{(\w+)\}(?: for (\d+) rounds?)?\. In addition,[\s\S]*?@Damage\[[^\]]+\]\] damage \(@Check\[(\w+)\|dc:(\d+)\|basic[^\]]*\]\)/i.exec(html);
    if (jar && components.length === 2 && jar[1].toLowerCase() === own) {
        const next = clone(plan);
        const [fixed, second] = components.map((component) => component.id);
        const deaf = { kind: "condition", slug: jar[3].toLowerCase(), value: null, duration: jar[4] ? { mode: "fixed", value: Number(jar[4]), unit: "rounds", expiry: "turn-start" } : null };
        next.resolution.sharedDamage = pool(plan, [fixed]);
        const fortTraits = checkTraits(/@Check\[\w+\|dc:\d+([^\]]*)\]/.exec(jar[0])?.[1]);
        if (fortTraits.length) next.resolution.check = { ...next.resolution.check, traits: fortTraits };
        const after = plain(html.slice(html.indexOf(jar[0]) + jar[0].length)).replace(/^\.\s*/, "").split(/(?<=\.)\s/)[0];
        for (const degree of DEGREES) {
            const row = next.resolution.outcomes[degree];
            row.damage = { mode: "shared", multiplier: 1, sourceComponentIds: [fixed] };
            row.effects = FAILED.includes(degree) ? [clone(deaf)] : [];
            row.followUps = [{ kind: "save", check: saveCheck(jar[5], jar[6], true), sharedDamage: pool(plan, [second]), outcomes: basicRows([second]) }];
            if (after) row.manualInstructions = [...(row.manualInstructions ?? []).filter((line) => line !== after), after];
        }
        return next;
    }
    return null;
}

// "If the pungent cloud was triggered by open flame, chemicals in the air ignite …, dealing @Damage[…] damage to all creatures in the area
// (@Check[reflex|dc:45|basic] save), after which the pungent cloud disperses." Two ways: without a flame, its own save only; with one, the
// explosion too.
function byOpenFlame(html, plan, own) {
    const match = /If [^.]*? was triggered by (?:an )?open flame, [^.]*?dealing @Damage\[[^\]]*?(?:\][^\]]*?)*\] damage to all creatures in the area \(@Check\[(\w+)\|dc:(\d+)\|basic[^\]]*\] save\)(, after which [^.]*)?\./i.exec(html);
    const components = plan.resolution.sharedDamage?.components ?? [];
    if (!match || !components.length || match[1].toLowerCase() === own) return null;
    const without = clone(plan);
    without.resolution.sharedDamage = null;
    const ownTraits = checkTraits(new RegExp(`@Check\\[${own}\\|dc:\\d+([^\\]]*)\\]`, "i").exec(html)?.[1]);
    if (ownTraits.length) without.resolution.check = { ...without.resolution.check, traits: ownTraits };
    for (const degree of DEGREES) without.resolution.outcomes[degree].damage = noDamage();
    const flame = clone(without);
    const explosion = pool(plan, components.map((component) => component.id));
    for (const degree of DEGREES) flame.resolution.outcomes[degree].followUps = [...(flame.resolution.outcomes[degree].followUps ?? []), { kind: "save", check: saveCheck(match[1], match[2], true), sharedDamage: explosion, outcomes: basicRows(components.map((component) => component.id)) }];
    if (match[3]) flame.resolution.reminders = [...(flame.resolution.reminders ?? []), plain(match[3]).replace(/^, after which /i, "Then ").replace(/$/, ".")];
    return { builtin: "modes", actions: 1, trigger: plan.trigger, modes: [{ name: "Not by an open flame", plan: without }, { name: "By an open flame (it ignites)", plan: flame }] };
}

// (Saves audit, Ball Lightning Breath: "The lightning then arcs to up to three secondary targets within 30 feet of the primary target, striking the
// closest available targets first. The secondary bolts … deal the same rolled damage value as the primary bolt (DC 22 basic Reflex)." — one roll
// for all; the arcs' card follows at its own DC.)
function chainBolt(html, plan, own) {
    const match = new RegExp(`arcs to up to (\\w+) secondary targets within (\\d+) feet of the primary target, striking the closest available targets first\\. The secondary bolts each strike one secondary target and deal the same rolled damage value as the primary bolt \\(@Check\\[(\\w+)\\|dc:(\\d+)(\\|basic)?[^\\]]*\\] save\\)`, "i").exec(html);
    const components = plan.resolution.sharedDamage?.components ?? [];
    if (!match || components.length !== 1 || plan.targeting?.target !== "1 creature") return null;
    const count = { one: 1, two: 2, three: 3, four: 4, five: 5 }[match[1].toLowerCase()] ?? Number(match[1]);
    if (!count) return null;
    return { ...plan, chain: { count, within: Number(match[2]), check: saveCheck(match[3], match[4], Boolean(match[5])) } };
}

// (Saves audit: "Label player controls by purpose" — a staged ability's buttons say what each save is against, from its own failure: "Roll Reflex
// to avoid falling into the freezing water", then "Roll Fortitude against cold"; "Roll Reflex against grabbed", then "Roll Fortitude against
// prone". Its ways too (Pungent Cloud by an open flame). Only where nothing says it, "(first save)" / "(next save)".)
function withPurposes(plan) {
    for (const way of plan?.modes ?? []) if (way?.plan) withPurposes(way.plan);
    const resolution = plan?.resolution;
    if (!resolution?.outcomes) return plan;
    let staged = false;
    for (const row of Object.values(resolution.outcomes)) {
        for (const follow of row?.followUps ?? []) {
            if (follow?.kind !== "save" || !follow.check) continue;
            staged = true;
            follow.check = { ...follow.check, purpose: purposeOf(follow) ?? "(next save)" };
        }
    }
    if (staged && resolution.check && !resolution.check.purpose) resolution.check = { ...resolution.check, purpose: purposeOf(resolution) ?? "(first save)" };
    return plan;
}

function purposeOf(stage) {
    const failed = ["failure", "criticalFailure"].map((degree) => stage.outcomes?.[degree]).filter(Boolean);
    const components = stage.sharedDamage?.components ?? [];
    const types = new Set();
    for (const row of failed) {
        if (row.damage?.mode === "none") continue;
        for (const component of components) {
            if (row.damage?.sourceComponentIds?.length && !row.damage.sourceComponentIds.includes(component.id)) continue;
            for (const [, kinds] of String(component.formula ?? "").matchAll(/\[([a-z,-]+)\]/g)) for (const kind of kinds.split(",")) if (kind && kind !== "persistent") types.add(kind);
        }
    }
    const conditions = new Set(failed.flatMap((row) => (row.effects ?? []).filter((effect) => effect?.kind === "condition" && effect.slug !== "persistent-damage").map((effect) => effect.slug)));
    // (Recheck 13: "to avoid being grabbed", "to stay standing" — conditions said as what the save keeps from happening.)
    const kept = [...conditions].map((slug) => (slug === "prone" ? "knocked prone" : `being ${slug}`));
    if (types.size && kept.length) return `against ${[...types].join(" and ")} damage and ${kept.join(" and ")}`;
    if (types.size) return `against ${[...types].join(" and ")}`;
    if (conditions.size === 1 && conditions.has("prone")) return "to stay standing";
    if (kept.length) return `to avoid ${kept.join(" and ")}`;
    const said = failed[0]?.manualInstructions?.[0];
    const match = /^\{target\} (\w+?)s (.+?)\.?$/.exec(String(said ?? ""));
    if (!match) return null;
    const verb = match[1].endsWith("e") && !match[1].endsWith("ee") ? match[1].slice(0, -1) : match[1];
    return `to avoid ${verb}ing ${match[2]}`;
}
