// A live-play confirmation card for an ability, as pure data and HTML: the
// ability's plan, who uses it, its targets and their rolls, and what Apply did.
// The Foundry side (scripts/live.js) makes the rolls, keeps the card's state in
// its chat message's flags and applies the results.

import { floorLabel, isFloor } from "./floor.js";

export const CARD_VERSION = 1;
export const DEGREE_LABELS = Object.freeze({ criticalFailure: "critical failure", failure: "failure", success: "success", criticalSuccess: "critical success" });

const STATISTIC_LABELS = { ac: "AC", fortitude: "Fortitude", reflex: "Reflex", will: "Will", perception: "Perception", athletics: "Athletics", acrobatics: "Acrobatics", intimidation: "Intimidation", deception: "Deception" };
// (A special attack's slug, batch 121: "efficient-capture" → "Efficient Capture".)
export const statisticLabel = (slug) => STATISTIC_LABELS[slug] ?? String(slug ?? "").split("-").map((word) => word.replace(/^./, (letter) => letter.toUpperCase())).join(" ");
// PF2e selectors as the card says them ("all-speeds", batch 121: its Speeds).
export const selectorLabel = (selector) => ({ "all-speeds": "Speeds" })[selector] ?? selector;
// (2026-10-20) What a modifier is to, in words: "Escape" for one only on PF2e's Escape, "attack-roll against creatures other than Valeros"; and
// how it ends early: " or until it Escapes (DC 18)", " or until it uses an Interact action to remove the glitter".
export const modifierTarget = (modifier, sourceName = null) => `${(modifier?.predicate ?? []).includes("action:escape") ? "Escape" : selectorLabel(modifier?.selector)}${modifier?.against === "others" ? ` against creatures other than ${sourceName ?? "its source"}` : ""}`;
export const endWords = (thing) => `${Number(thing?.escape?.dc) > 0 ? ` or until it Escapes (DC ${Number(thing.escape.dc)})` : ""}${thing?.until ? ` or until ${thing.until}` : ""}`;

const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);

// Has the plan the incapacitation trait (its own traits or its activation's)?
export const incapacitates = (plan) => [...(plan?.traits ?? []), ...(plan?.activation?.traits ?? [])].includes("incapacitation");

// (2026-10-29, the item module's Spirit-Sealing Fulu, Tusk and Fang Chain and Gearbinder Oil: PF2e takes an incapacitation effect's level from
// the item the save is rolled with, else the source creature's — and the last dose of a consumable is deleted before its save is rolled.)
// The physical item a card is for, as it stood when the card was posted: { type, level, img, traits }, or null for anything else.
const PHYSICAL = ["armor", "backpack", "book", "consumable", "equipment", "shield", "treasure", "weapon"];
export function itemRecord(item) {
    const level = Number(item?.system?.level?.value ?? item?.level);
    if (!PHYSICAL.includes(item?.type) || !Number.isFinite(level)) return null;
    const traits = item.system?.traits?.value ?? item.traits ?? [];
    return { type: item.type, level, img: item.img ?? null, traits: [...traits].filter((trait) => typeof trait === "string") };
}

// A stand-in for it once it's gone, for the save's roll (an unsaved item on the user): its source, or null with no record. Its id is the
// item's, so the roll's origin is the same.
export function standInSource(ability, plan) {
    const record = ability?.item;
    if (!record || !PHYSICAL.includes(record.type) || !Number.isFinite(Number(record.level))) return null;
    const id = String(ability.uuid ?? "").split(".").at(-1);
    const traits = [...new Set([...(record.traits ?? []), ...(plan?.traits ?? [])])];
    return { ...(/^[A-Za-z0-9]{16}$/.test(id) ? { _id: id } : {}), name: ability.name, type: record.type, ...(record.img ? { img: record.img } : {}), system: { level: { value: Number(record.level) }, traits: { value: traits } } };
}

// (2026-10-27, for the item module's Hunter's Dawn and Soulspark Candle.) What a card's damage carries into PF2e's applyDamage: the plan's
// damageOptions as its roll options (PF2e's IWR exceptions read them, "item:rune:property:ghost-touch"), and the resistance and immunities its
// resolution ignores (the core's applyDamage patch). → { rollOptions?: [..], ignoreResistance?: [..], ignoreImmunity?: [..] }
export function damageExtras(plan) {
    const options = [plan?.damageOptions ?? []].flat().filter((option) => typeof option === "string" && option);
    const resistance = [plan?.resolution?.ignoreResistance ?? []].flat().filter((entry) => entry && typeof entry === "object");
    const immunity = [plan?.resolution?.ignoreImmunity ?? []].flat().filter((type) => typeof type === "string" && type);
    return { ...(options.length ? { rollOptions: options } : {}), ...(resistance.length ? { ignoreResistance: resistance } : {}), ...(immunity.length ? { ignoreImmunity: immunity } : {}) };
}

// What a plan asks for: a save each target attempts against a fixed DC, or the
// user's check against each target's DC. null when it rolls nothing a card can.
export function cardCheck(plan) {
    const check = plan?.resolution?.check;
    if (!check) return null;
    // (Batch 286: the save's own bonus or penalty, Inject Venom's −2 after a critical hit; a save rolled twice, the worse kept: misfortune.)
    // (2026-10-27, for the item module's Horn of the Aoyin: an incapacitation effect — PF2e's own save adjustment, by the item's level or the
    // source's.)
    // (2026-10-27, the item module's Essence Prism: a secret check — PF2e's blind roll, its result on the card for the GM only.)
    if (check.roll === "save" && check.against?.dc === "fixed") return { kind: "save", statistic: check.statistic, dc: check.against.value, basic: !!check.basic, ...(check.purpose ? { purpose: String(check.purpose) } : {}), ...(Number(check.bonus?.value) ? { bonus: { value: Number(check.bonus.value), type: check.bonus.type ?? "untyped" } } : {}), ...(check.misfortune ? { misfortune: true } : {}), ...(incapacitates(plan) ? { incapacitation: true } : {}), ...(check.secret ? { secret: true } : {}), ...(Array.isArray(check.traits) && check.traits.length ? { traits: [...check.traits] } : {}) };
    // No roll ("The target takes 3d8 fire damage"): every target is affected (2026-10-10).
    if (check.roll === "automatic") return { kind: "automatic" };
    // (A bonus of its own, "a +4 status bonus to the Athletics check", batch 36: added to the roll.)
    // (Batch 288: a set modifier of its own — Envelop's "+16", a spell attack modifier in place of Athletics — rolled as that.)
    // (Follow-up audit A4, Snuff: each target's flat check against a fixed DC — rolled by the target, as a save is.)
    if (check.roll === "flat" && check.against?.dc === "fixed" && Number(check.against.value) > 0) return { kind: "save", statistic: "flat", dc: Number(check.against.value), basic: false };
    // (Follow-up audit A4, Call to Halt: once — one roll, its total against each target's DC.)
    if (check.roll === "skill" && check.against?.dc === "target") return { kind: "check", statistic: [].concat(check.statistic)[0], against: check.against.statistic, ...(check.once ? { once: true } : {}), ...(Number(check.bonus?.value) ? { bonus: { value: Number(check.bonus.value), type: check.bonus.type ?? "untyped" } } : {}), ...(Number.isFinite(check.modifier) ? { modifier: check.modifier } : {}), ...(check.secret ? { secret: true } : {}) };
    // (2026-10-27, the item module's Mindsponge: the user's own skill against a fixed DC, its rows on each target — "a DC 28 Medicine check".)
    // (2026-10-30, the feat module's Guiding Words: "against the hard DC for the target's level" — each target's own, by its level.)
    if (check.roll === "skill" && check.against?.dc === "level") return { kind: "check", statistic: [].concat(check.statistic)[0], against: null, dc: null, levelDC: { adjustment: Number(check.against.adjustment) || 0 }, ...(check.secret ? { secret: true } : {}) };
    if (check.roll === "skill" && check.against?.dc === "fixed" && Number(check.against.value) > 0) return { kind: "check", statistic: [].concat(check.statistic)[0], against: null, dc: Number(check.against.value), ...(Number(check.bonus?.value) ? { bonus: { value: Number(check.bonus.value), type: check.bonus.type ?? "untyped" } } : {}), ...(check.secret ? { secret: true } : {}) };
    return null;
}

// A new card's state. source: { actorUuid, tokenUuid, name }; targets: [{ actorUuid, tokenUuid, name }].
// cause: why it appeared, for the header ("entered the aura"); aura: { key, when } for an aura's card;
// warning: a line for the GM ("Avalanche Breath is still recharging: 2 rounds left.").
// An ability used in one of several ways (a dragon's two breath weapons): a card where the GM picks the way, which then
// becomes that way's card (createCard). modes: [{ name, plan }], plan null for a way the GM resolves by hand.
export function createModeCard({ modes, ability, source, targets, warning = null, all = false, history = null, hit = null, critical = null }) {
    return {
        version: CARD_VERSION,
        kind: "modes",
        ability: { name: ability?.name ?? "Ability", uuid: ability?.uuid ?? null, slug: null },
        source,
        // (Batch 179: a way that casts a spell keeps its plan, for its cast card. Batch 274: so does a way that's a builtin — a stance, a
        // self-effect — and a way played by hand keeps its words.)
        // (Every way in turn: a PF2e effect's way too, played as its own ability.)
        modes: modes.map((mode) => ({ name: mode.name, plan: mode.plan && (mode.plan.builtin === "cast-spell" || (mode.plan.builtin && !["no-effect", "modes"].includes(mode.plan.builtin)) || cardCheck(mode.plan) || (all && mode.plan.resolution?.kind === "effect")) ? mode.plan : null, ...(mode.notes?.length ? { notes: [...mode.notes] } : {}), ...(mode.group ? { group: mode.group } : {}) })),
        ...(all ? { all: true, used: [] } : {}),
        // (Follow-up audit C1: ways that can't be picked twice running — Cherub's Arrow, Eye Ray — and Eye Ray's rest after all of them.)
        ...(history ? { history } : {}),
        // (Recheck C1: the Strike hit its ways are for — Eye Ray's, its creature and degree — and the critical hit the GM is asked about once,
        // the arrows'.)
        ...(hit ? { hit } : {}),
        ...(critical ? { critical } : {}),
        warning,
        targets: targets.map((target) => ({ actorUuid: target.actorUuid, tokenUuid: target.tokenUuid ?? null, name: target.name })),
        status: "choose",
        results: []
    };
}

// An ability whose result is a PF2e effect (Battle Cry, Raise Guard, Fiery Rhetoric): a card naming who gets it, with
// the GM's Apply. targets: [{ actorUuid, tokenUuid, name, allied }] (allied: on the user's side); none when the
// effect is the user's own.
export function createEffectCard({ plan, ability, source, targets, warning = null }) {
    const application = plan?.resolution?.applications?.[0];
    if (plan?.resolution?.kind !== "effect" || !application) return null;
    return {
        version: CARD_VERSION,
        kind: "effect",
        modes: null,
        ability: { name: ability?.name ?? plan?.source?.name ?? "Ability", uuid: ability?.uuid ?? plan?.source?.uuid ?? null, slug: abilitySlug(plan, ability?.name) },
        source,
        plan,
        check: null,
        warning,
        targets: application.recipients === "self" ? [] : targets.map((target, index) => ({ id: `t${index}`, actorUuid: target.actorUuid, tokenUuid: target.tokenUuid ?? null, name: target.name, allied: Boolean(target.allied) })),
        status: "open",
        results: []
    };
}

// An ability that casts a spell or has its effects (Dominate, Turn to Mist): a card with the spell, its rank and DC (the GM
// can change them) and what the ability changes, and the GM's Cast, which casts the spell through PF2e. plan: the
// compiler's { builtin: "cast-spell" }; spell: { uuid, name }; rank, dc: what the card starts with (the plan's, or the
// creature's own); attack: its spell attack modifier (dc − 10 unless the text gives a counteract or attack modifier).
export function createCastCard({ plan, ability, source, spell, rank, dc, warning = null }) {
    if (plan?.builtin !== "cast-spell") return null;
    return {
        version: CARD_VERSION,
        kind: "cast",
        modes: null,
        ability: { name: ability?.name ?? plan.source?.name ?? "Ability", uuid: ability?.uuid ?? plan.source?.uuid ?? null, slug: null },
        source,
        // (Batch 275: none named — the GM names it on the card, within pick's rank and rarity.)
        spell: { uuid: spell?.uuid ?? plan.spell?.uuid ?? null, name: spell?.name ?? plan.spell?.name ?? (plan.pick ? "a spell the GM names" : "the spell") },
        ...(plan.pick ? { pick: { ...plan.pick } } : {}),
        rank: rank ?? plan.rank ?? null,
        dc: dc ?? plan.dc ?? null,
        attack: plan.attack ?? null,
        tradition: plan.tradition ?? null,
        notes: [...(plan.notes ?? [])],
        check: null,
        warning,
        targets: [],
        status: "open",
        results: []
    };
}

// Who an effect card's effect goes to, in words.
export function effectRecipients(state) {
    const application = state.plan?.resolution?.applications?.[0] ?? {};
    const area = state.plan?.targeting?.area;
    if (application.recipients === "self") return "on itself";
    if (application.recipients === "allies-in-area") return area?.value ? `on its allies within ${area.value} feet (target them)` : "on the allies you target";
    return "on the creature you target";
}

// The ability's slug, for its immunity effects and marks: PF2e's, or one from its name (most bestiary
// abilities have none, and without it Apply couldn't record "immune to the Revenant's Baleful Shriek").
// (2026-10-20, for the item module: "immune to all aetheric irritants" — one key for an item's grades, trigger.immunity.slug.) The key a
// temporary immunity is recorded and checked by: the immunity's own slug, else the ability's (its plan's, else one from its name).
export function immunityKey(plan, name = null) {
    return plan?.trigger?.immunity?.slug ?? abilitySlug(plan, name);
}

export function abilitySlug(plan, name = null) {
    const slug = plan?.source?.slug;
    if (slug) return slug;
    const from = name ?? plan?.source?.name;
    return from ? String(from).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || null : null;
}

// The action counts a plan's damage depends on (a troop's attacks: 1, 2 or 3 actions), lowest first; [] for one cost.
export function actionCounts(plan) {
    const variants = plan?.resolution?.native?.byActions;
    return variants && typeof variants === "object" ? Object.keys(variants).map(Number).filter(Number.isFinite).sort((a, b) => a - b) : [];
}

export function createCard({ plan, ability, source, targets, rider = null, cause = null, aura = null, warning = null, moveFrom = null, zone = null }) {
    const check = cardCheck(plan);
    if (!check) return null;
    const counts = actionCounts(plan);
    return {
        version: CARD_VERSION,
        // A card that was a choice of ways before (createModeCard) is one no longer.
        kind: "resolve",
        modes: null,
        // How many actions the monster spent, for damage by the number of actions (the GM picks; the fewest at first).
        actions: counts.length ? counts[0] : null,
        ability: { name: ability?.name ?? plan?.source?.name ?? "Ability", uuid: ability?.uuid ?? plan?.source?.uuid ?? null, slug: abilitySlug(plan, ability?.name), ...(ability?.item ? { item: ability.item } : {}) },
        source,
        plan,
        check,
        rider,
        cause,
        aura,
        warning,
        // (A token uuid its pushes and pulls are measured from instead of the source's — postCard's moveFrom.)
        ...(moveFrom ? { moveFrom } : {}),
        // (2026-10-27: the zone's Region a zone's save card came from — its row Effects flagged whileInside go when the creature leaves it.)
        ...(zone ? { zone } : {}),
        targets: targets.map((target, index) => ({ id: `t${index}`, actorUuid: target.actorUuid, tokenUuid: target.tokenUuid ?? null, name: target.name, dc: target.dc ?? null, total: null, natural: null, degree: check.kind === "automatic" ? "success" : null })),
        status: "open",
        results: []
    };
}

// The roll a target row waits for, as the identifier its roll carries.
export const rollIdentifier = (cardId, targetId) => `aar:${cardId}:${targetId}`;

export function parseIdentifier(identifier) {
    const match = /^aar:([^:]+):([^:]+)$/.exec(String(identifier ?? ""));
    return match ? { cardId: match[1], targetId: match[2] } : null;
}

// Records a roll on the card. Returns the new state (or the same one if the target isn't there).
export function recordRoll(state, targetId, { total, natural, degree }) {
    if (!DEGREE_LABELS[degree]) return state;
    const next = { ...state, targets: state.targets.map((target) => (target.id === targetId ? { ...target, total, natural, degree } : target)) };
    // (Follow-up audit A4) One check for every target (check.once): its total against each other row's DC too — rows still open, or every row
    // when it's PF2e's reroll of that one check.
    if (!state.check?.once || !Number.isFinite(total)) return next;
    return { ...next, onceRoll: { from: targetId, total, natural }, targets: next.targets.map((target) => (target.id === targetId || !Number.isFinite(target.dc) ? target : { ...target, total, natural, degree: degreeFrom(total, natural, target.dc), shared: targetId })) };
}
// PF2e's degree: 10 over the DC or more a critical success, 10 under or more a critical failure; a natural 20 one better, a natural 1 one worse.
const DEGREE_ORDER = ["criticalFailure", "failure", "success", "criticalSuccess"];
export function degreeFrom(total, natural, dc) {
    let index = total >= dc + 10 ? 3 : total >= dc ? 2 : total <= dc - 10 ? 0 : 1;
    if (natural === 20) index = Math.min(3, index + 1);
    if (natural === 1) index = Math.max(0, index - 1);
    return DEGREE_ORDER[index];
}

// The DC for a level (levels −1 to 25) and the words for its adjustments.
const LEVEL_DCS = [13, 14, 15, 16, 18, 19, 20, 22, 23, 24, 26, 27, 28, 30, 31, 32, 34, 35, 36, 38, 39, 40, 42, 44, 46, 48, 50];
const LEVEL_DC_WORDS = { [-2]: "an easy", 0: "a standard", 2: "a hard", 5: "a very hard" };
export function levelDCOf(level, adjustment = 0) {
    const index = Number(level) + 1;
    return Number.isInteger(index) ? LEVEL_DCS[Math.max(0, Math.min(LEVEL_DCS.length - 1, index))] + adjustment : null;
}

export const allRolled = (state) => state.targets.length > 0 && state.targets.every((target) => target.degree);

// The check line under the title: "DC 33 basic Reflex save" or "Athletics against each target's Fortitude DC".
export function checkLine(state) {
    const check = state.check;
    const signed = (value) => `${value < 0 ? "−" : "+"}${Math.abs(value)}`;
    const bonus = check.bonus ? ` (${signed(check.bonus.value)} ${check.bonus.type})` : "";
    // (Batch 286: its own bonus or penalty on the save, and a save rolled twice.)
    // (2026-10-16: the target's Perception against a fixed DC, rolled as a save — Mercurial Mantle's: a check, as PF2e says.)
    const secret = check.secret ? ", rolled in secret" : "";
    if (check.kind === "save") return `DC ${check.dc}${check.basic ? " basic" : ""} ${statisticLabel(check.statistic)} ${["fortitude", "reflex", "will"].includes(check.statistic) ? "save" : "check"}${bonus}${check.misfortune ? ", rolled twice (the worse kept)" : ""}${check.incapacitation ? " (incapacitation)" : ""}${secret}`;
    if (check.kind === "automatic") return "no roll";
    // (A Strike activity's results: by the Strike already rolled against the target's AC.)
    if (check.against === "ac") return `${statisticLabel(check.statistic)}${Number.isFinite(check.modifier) ? ` ${signed(check.modifier)}` : ""} against the target's AC`;
    // (Batch 288: a set modifier of its own.)
    if (check.levelDC) return `${statisticLabel(check.statistic)} check against ${LEVEL_DC_WORDS[check.levelDC.adjustment] ?? "a"} DC for each target's level${secret}`;
    if (!check.against && Number.isFinite(check.dc)) return `DC ${check.dc} ${statisticLabel(check.statistic)} check${bonus}${secret}`;
    return `${statisticLabel(check.statistic)}${Number.isFinite(check.modifier) ? ` ${signed(check.modifier)}` : ""}${bonus} against each target's ${statisticLabel(check.against)} DC${secret}`;
}

// The card's HTML. Buttons carry data-aar-action ("roll", "roll-all", "targets",
// "apply") and data-target-id; the Foundry side shows each to whoever may press it.
// (Astra's UI sweep 12-21: the targeting hint only where someone may still target — the GM's instruction for GMs, a waiting line for
// everyone else; nothing on a closed or locked card.)
const targetHint = (state, gmText) => state.status !== "open" || state.plan?.lockTargets || state.plan?.trigger?.followUp?.strict || state.plan?.trigger?.nextHit ? ""
    : `<p class="aar-hint" data-aar-gm-text="true">${gmText}</p><p class="aar-hint" data-aar-player-text="true">Waiting for the GM to choose targets.</p>`;
export function cardHTML(state) {
    const exit = state.status === "applied" && state.plan?.objectAction?.kind === "inhabit" && !state.exited &&
        (state.noSave || ["failure", "criticalFailure"].includes(state.targets[0]?.degree))
        ? '<button type="button" data-aar-action="object-exit" data-gm-only="true">Leave or destroy object</button>' : "";
    // (Follow-up audit C3-move-manual: a strike-activity's Leap or Step — each group one pick, the GM's to place on the canvas.)
    if (state.kind === "move") return `<section class="pf2e-aar-card"><header><strong>${escape(state.ability.name)}</strong></header>${(state.moves ?? []).map((group, index) => `<p class="aar-actions">${group.when === "after" ? (group.needs === "hit" ? "After its Strike hits" : "After its Strike") : group.when === "during" ? "Before or during its Strike" : "Before its Strike"}: ${group.done === true ? "done" : group.done ? "being placed" : group.choices.map((choice, which) => `<button type="button" data-aar-action="move-pick" data-group="${index}" data-choice="${which}" data-gm-only="true">${escape(choice.label)}</button>`).join("")}</p>`).join("")}${(state.results ?? []).length ? `<p>${escape(state.results.join(" "))}</p>` : ""}</section>`;
    if (state.kind === "object") return `<section class="pf2e-aar-card"><header><strong>${escape(state.ability.name)}</strong></header><p>${escape(state.warning)}</p><p>${escape(state.results.join(" "))}</p>${exit}</section>`;
    if (state.kind === "modes") return modeCardHTML(state);
    if (state.kind === "cast") return castCardHTML(state);
    if (state.kind === "effect") return effectCardHTML(state);
    const rows = state.targets.map((target) => {
        // A save: the target's roll; a check: the user's roll against the target's DC.
        const roll = state.check.kind === "check" ? `${statisticLabel(state.check.statistic)} ${target.total} vs ${state.check.against === "ac" ? "AC" : "DC"} ${target.dc}` : `${target.total}`;
        // (A secret check's result: the GM's alone — wireCard keeps data-aar-gm-text for GMs, data-aar-player-text for the rest.)
        const shown = (html) => (state.check.secret ? `<span data-aar-gm-text="true">${html}</span><span class="aar-result" data-aar-player-text="true">rolled in secret</span>` : html);
        const result = state.check.kind === "automatic" ? `<span class="aar-result">affected</span>`
            : target.degree
            ? shown(`<span class="aar-result aar-${escape(target.degree)}">${escape(roll)}: ${escape(DEGREE_LABELS[target.degree])}</span>`)
            : state.status === "open" ? `<button type="button" data-aar-action="roll" data-target-id="${escape(target.id)}">Roll ${escape(state.check.kind === "save" ? statisticLabel(state.check.statistic) : statisticLabel(state.check.statistic))}${state.check.purpose ? ` ${escape(state.check.purpose)}` : ""}</button>` : "<span class=\"aar-result\">not rolled</span>";
        return `<li class="aar-target" data-target-id="${escape(target.id)}"><span class="aar-name">${escape(target.name)}</span>${result}</li>`;
    }).join("");
    const controls = state.status === "open"
        ? `<footer class="aar-controls">${state.plan?.trigger?.followUp?.strict || state.plan?.trigger?.nextHit || state.plan?.lockTargets ? "" : `<button type="button" data-aar-action="targets" data-gm-only="true">${state.plan?.targeting?.around || state.plan?.targeting?.inSpace ? "Refresh area" : "Use my targets"}</button>`}${state.check.kind === "automatic" ? "" : `<button type="button" data-aar-action="roll-all" data-gm-only="true"${state.targets.some((target) => !target.degree) ? "" : " disabled"}>Roll the rest</button>`}<button type="button" data-aar-action="apply" data-gm-only="true"${allRolled(state) ? "" : " disabled"}>Apply</button></footer>`
        : "";
    // (Recheck 4: a later save that couldn't be posted — the GM's button to post just that.)
    const curseEvents = state.status === "applied" && state.curseId ? {
        grave: { night: "Night", burial: "Enter burial site", release: "Hag releases curse or dies" },
        idols: { objects: "Update religious objects" },
        cat: { hour: "Hourly Will save" },
        fragment: { spell: "Ally-only spell counteract" }
    }[state.plan?.curse?.kind] : null;
    const curse = Object.entries(curseEvents ?? {}).map(([event, label]) =>
        `<button type="button" data-aar-action="curse-${event}" data-gm-only="true">${label}</button>`).join("");
    // (Follow-up audit C3-move-manual, Unified Timeline: its own teleport, and the creature's after a failed save — each placed once.)
    const teleports = state.plan?.teleportAfter && state.status !== "applying"
        ? [["self", state.source?.name ?? "itself"], ...(state.targets?.[0] ? [["target", state.targets[0].name]] : [])]
            .filter(([who]) => state.teleported?.[who] !== true).map(([who, name]) => `<button type="button" data-aar-action="teleport" data-who="${who}" data-gm-only="true">Teleport ${escape(name)}${who === "target" && !(state.status === "applied" && ["failure", "criticalFailure"].includes(state.targets[0].degree)) ? " (if willing)" : ""}</button>`).join("") : "";
    const bond = state.status === "applied" && state.bondActive
        ? '<button type="button" data-aar-action="split-bond" data-gm-only="true">Split damage</button>' : "";
    const plague = state.status === "applied" && state.plan?.exposure === "plague" && !state.plagueReturn
        ? state.targets.filter(row => ["failure", "criticalFailure"].includes(row.degree)).map(row =>
            `<button type="button" data-aar-action="plague-return" data-target-id="${escape(row.id)}" data-gm-only="true">Confirm first plague death — ${escape(row.name)}</button>`).join("") : "";
    const pendingControls = state.status !== "open" && state.pendingStages?.length ? `<footer class="aar-controls"><button type="button" data-aar-action="stage" data-gm-only="true">Post the next save</button></footer>` : "";
    const results = state.results.length ? `<ul class="aar-applied"${state.check.secret ? ' data-aar-gm-text="true"' : ""}>${state.results.map((line) => `<li>${escape(line)}</li>`).join("")}</ul>` : "";
    // (Recheck 34: an area fixed by the printed text — nobody eligible in it; Refresh area after creatures move.)
    const empty = state.targets.length ? "" : state.plan?.targeting?.around || state.plan?.targeting?.inSpace ? targetHint(state, "No eligible creature is in its area. After creatures move, press Refresh area.") : targetHint(state, "No targets: target the creatures, then press Use my targets.");
    const rider = state.rider ? ` <span class="aar-rider">after ${escape(state.rider.strikeName)}</span>` : state.cause ? ` <span class="aar-rider">${escape(state.cause)}</span>` : "";
    const warning = state.warning ? `<p class="aar-warning">${escape(state.warning)}</p>` : "";
    // (Recheck 37: a move through creatures up to a size — its limits on the card: the size, how far it moves, each creature once.)
    const trample = state.plan?.targeting?.trample;
    const limits = trample?.size && trample.size !== "gargantuan" ? `<p class="aar-hint">Only ${escape(trample.size[0].toUpperCase() + trample.size.slice(1))} or smaller creatures, each once; it moves up to ${trample.strides === 2 ? "double its Speed" : "its Speed"}.</p>` : "";
    // Damage by the number of actions: the GM's pick while the card is open, then the count used.
    const counts = actionCounts(state.plan);
    const actions = !counts.length ? ""
        : state.status === "open" ? `<p class="aar-actions">Actions spent: ${counts.map((count) => `<button type="button" data-aar-action="actions" data-actions="${count}" data-gm-only="true"${count === state.actions ? ' class="aar-chosen" disabled' : ""}>${count}</button>`).join("")}</p>`
        : `<p class="aar-actions">With ${escape(state.actions ?? counts[0])} action${(state.actions ?? counts[0]) === 1 ? "" : "s"}</p>`;
    // (Batch 142, Eye Beams: a damage type of the monster's choosing — the GM's pick while the card is open, the first at first.)
    const types = state.plan?.resolution?.casterChoice?.kind === "damage-type" ? state.plan.resolution.casterChoice.values ?? [] : [];
    const chosenType = state.damageType ?? types[0];
    const typePicker = !types.length ? ""
        : state.status === "open" ? `<p class="aar-actions">Damage type: ${types.map((type) => `<button type="button" data-aar-action="damage-type" data-type="${escape(type)}" data-gm-only="true"${type === chosenType ? ' class="aar-chosen" disabled' : ""}>${escape(type)}</button>`).join("")}</p>`
        : `<p class="aar-actions">As ${escape(chosenType)} damage</p>`;
    return `<section class="pf2e-aar-card" data-aar-status="${escape(state.status)}"><header><strong>${escape(state.ability.name)}</strong>${rider}<span class="aar-check">${escape(checkLine(state))}</span></header>${warning}${limits}${actions}${typePicker}${empty}<ul class="aar-targets">${rows}</ul>${results}${controls}${pendingControls}${plague}${bond}${curse}${exit}${teleports}</section>`;
}

// An effect card: the effect, who gets it, the targets (allies marked), Apply.
function effectCardHTML(state) {
    const application = state.plan?.resolution?.applications?.[0] ?? {};
    const self = application.recipients === "self";
    const allies = application.recipients === "allies-in-area";
    const rows = state.targets.map((target) => `<li class="aar-target" data-target-id="${escape(target.id)}"><span class="aar-name">${escape(target.name)}</span><span class="aar-result">${allies && !target.allied ? "not an ally: left out" : target.allied ? "ally" : "foe"}</span></li>`).join("");
    const ready = self || state.targets.some((target) => !allies || target.allied);
    const controls = state.status === "open"
        ? `<footer class="aar-controls">${self || state.plan?.lockTargets ? "" : `<button type="button" data-aar-action="targets" data-gm-only="true">Use my targets</button>`}<button type="button" data-aar-action="apply" data-gm-only="true"${ready ? "" : " disabled"}>Apply</button></footer>`
        : "";
    const results = state.results.length ? `<ul class="aar-applied">${state.results.map((line) => `<li>${escape(line)}</li>`).join("")}</ul>` : "";
    const warning = state.warning ? `<p class="aar-warning">${escape(state.warning)}</p>` : "";
    const empty = self || state.targets.length ? "" : targetHint(state, "No targets: target the creatures, then press Use my targets.");
    return `<section class="pf2e-aar-card" data-aar-status="${escape(state.status)}"><header><strong>${escape(state.ability.name)}</strong><span class="aar-check">${escape(application.label ?? "Effect")} ${escape(effectRecipients(state))}</span></header>${warning}${empty}${rows ? `<ul class="aar-targets">${rows}</ul>` : ""}${results}${controls}</section>`;
}

// A spell cast: the spell, its rank and DC (fields the GM can change before Cast), the ability's changes, Cast.
function castCardHTML(state) {
    const warning = state.warning ? `<p class="aar-warning">${escape(state.warning)}</p>` : "";
    const notes = state.notes?.length ? `<ul class="aar-notes">${state.notes.map((note) => `<li>${escape(note)}</li>`).join("")}</ul>` : "";
    const numbers = [state.rank ? `rank ${state.rank}` : null, state.dc ? `DC ${state.dc}` : null, state.attack != null ? `+${state.attack}` : null].filter(Boolean).join(", ");
    const controls = state.status === "open"
        ? `<footer class="aar-controls aar-cast">${state.pick && !state.spell?.uuid ? `<label>Spell <input type="text" data-aar-field="spell" placeholder="its name"></label>` : ""}<label>Rank <input type="number" min="1" max="10" data-aar-field="rank" value="${escape(state.rank ?? "")}"></label><label>DC <input type="number" min="1" data-aar-field="dc" value="${escape(state.dc ?? "")}"></label><button type="button" data-aar-action="cast" data-gm-only="true">Cast ${escape(state.spell.name)}</button></footer>`
        : "";
    const results = state.results.length ? `<ul class="aar-applied">${state.results.map((line) => `<li>${escape(line)}</li>`).join("")}</ul>` : "";
    return `<section class="pf2e-aar-card" data-aar-status="${escape(state.status)}"><header><strong>${escape(state.ability.name)}</strong><span class="aar-check">${escape(state.spell.name)}${numbers ? ` (${escape(numbers)})` : ""}</span></header>${warning}${notes}${results}${controls}</section>`;
}

// A choice of ways: a GM button for each ("Flame", "Weakening Gas (by hand)").
function modeCardHTML(state) {
    const warning = state.warning ? `<p class="aar-warning">${escape(state.warning)}</p>` : "";
    // (Batch 274: every way in turn — the ones not used yet.)
    const buttons = state.status === "choose"
        ? `<footer class="aar-controls aar-modes">${state.modes.map((mode, index) => ((state.used ?? []).includes(index) ? "" : `<button type="button" data-aar-action="mode" data-mode="${index}" data-gm-only="true">${escape(mode.name)}${mode.plan ? "" : " (by hand)"}</button>`)).join("")}</footer>`
        : "";
    const results = state.results.length ? `<ul class="aar-applied">${state.results.map((line) => `<li>${escape(line)}</li>`).join("")}</ul>` : "";
    const targets = state.targets.length ? `<p class="aar-hint">Targets: ${escape(state.targets.map((target) => target.name).join(", "))}</p>` : "";
    return `<section class="pf2e-aar-card" data-aar-status="${escape(state.status)}"><header><strong>${escape(state.ability.name)}</strong><span class="aar-check">${state.status === "choose" ? (state.all ? `each in turn (${state.modes.length - (state.used ?? []).length} left)` : `which way? (${state.modes.length})`) : ""}</span></header>${warning}${targets}${results}${buttons}</section>`;
}

// Plain lines for what Apply did, from the core's changes. names: { id: name }.
export function changeLines(changes, names, { conditionLabel = (slug) => slug } = {}) {
    const lines = [];
    for (const change of changes) {
        const who = names[change.target] ?? "a creature";
        switch (change.op) {
            case "damage":
                lines.push(`${who} takes ${change.instances.map((instance) => `${instance.amount} ${instance.type}`).join(" and ")}`);
                break;
            case "condition":
                // "Valeros takes 1d4 persistent bleed" (the dice when they stand as rolled, else the amount).
                if (change.slug === "persistent-damage") {
                    const damage = change.damage ?? {};
                    const dice = damage.dice?.length && !damage.multiplier ? [...damage.dice.map((term) => `${term.factor && term.factor !== 1 ? `${term.factor}×` : ""}${term.count}d${term.die}`), damage.constant ? String(damage.constant) : null].filter(Boolean).join("+") : null;
                    lines.push(`${who} takes ${damage.formula ?? dice ?? damage.amount ?? "some"} persistent ${damage.type ?? "untyped"}`);
                    break;
                }
                // (2026-10-20: "reduces its slowed condition by 1", the stack below 0.)
                if (Number(change.stack?.by) < 0) {
                    lines.push(`${who}'s ${conditionLabel(change.slug)} drops by ${-Number(change.stack.by)}`);
                    break;
                }
                lines.push(`${who} is ${conditionLabel(change.slug)}${Number.isFinite(change.value) ? ` ${change.value}` : ""}${change.scope?.attacker ? ` to ${names[change.scope.attacker] ?? "one creature"}'s ${change.scope.uses === 1 ? "next " : ""}${change.scope.attacks === "melee" ? "melee " : ""}attack${change.scope.uses === 1 ? "" : "s"}` : ""}`);
                break;
            case "move":
                lines.push(`${who} is ${change.kind === "pull" ? "pulled" : "pushed"} ${change.distance} feet`);
                break;
            case "death":
                if (change.ifReducedTo === undefined) lines.push(`${who} dies`);
                break;
            case "affliction":
                lines.push(`${who} is afflicted with ${change.data?.name ?? "the affliction"} (stage ${change.data?.stage ?? 1})`);
                break;
            case "effect":
                // "Valeros takes −2 status to will (1 minutes)"
                if (change.effect?.kind === "modifier") {
                    const modifier = change.effect.modifier;
                    // (Batch 275: against one creature only, the change's against.)
                    // (2026-10-20: its early end, and "against creatures other than" the source.)
                    const ends = endWords(modifier);
                    const time = modifier.duration?.mode === "fixed" ? ` (${modifier.duration.value} ${modifier.duration.unit}${ends})` : ends ? ` (${ends.replace(/^ or /, "")})` : "";
                    lines.push(`${who} takes ${modifier.value < 0 ? "−" : "+"}${Math.abs(modifier.value)} ${modifier.type} to ${modifierTarget(modifier, names.source)}${change.against ? ` against ${names[change.against] ?? "that creature"}` : ""}${time}`);
                }
                // A dropped weapon is named by the Foundry side, which knows which one fell.
                if (change.effect?.kind === "disarm" && change.effect.what === "weaken") lines.push(`${who}'s grip is weakened (−${change.effect.penalty ?? 2} to attacks with that weapon)`);
                if (change.effect?.kind === "native") lines.push(`${who} gets ${change.effect.label ?? "the effect"}`);
                // (Batch 274: a note Effect, what the module can't play, on the creature.)
                if (change.effect?.kind === "note") lines.push(`${who} gets a note: ${change.effect.note?.label ?? "the ability's words"}`);
                // (2026-10-16: a condition floor, src/live/floor.js.)
                if (change.effect?.kind === "floor" && isFloor(change.effect.floor)) lines.push(`${who}: ${floorLabel(change.effect.floor).replace(/^Can't/, "can't")}`);
                if (change.effect?.kind === "swallow") lines.push(`${who} is swallowed (grabbed and slowed 1; ${change.effect.damage ? `takes ${change.effect.damage}` : "no damage"} at the end of each of its turns${change.effect.rupture ? `; Rupture ${change.effect.rupture}` : ""}${change.effect.escapeDC ? `; Escape DC ${change.effect.escapeDC}` : ""})`);
                break;
            case "note":
                // By-hand instructions name the creatures: {source} uses the ability on {target}.
                lines.push(String(change.text).replaceAll("{source}", names.source ?? "the user").replaceAll("{target}", names[change.target] ?? "the target"));
                break;
            default:
                break;
        }
    }
    return lines;
}
