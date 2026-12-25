// Live play: confirmation cards for monster abilities (docs/live-play.md).
//
// - A monster's ability message, or a Strike that hits and lists a rider, gets
//   a resolution card (on the active GM's client).
// - Each target's roll goes through PF2e, tagged with the card; whoever owns the
//   roller rolls (a target's owner its save, the GM the monster's checks), and
//   the active GM's client writes the result onto the card.
// - Apply (the GM) resolves the plan with the core, using the recorded rolls,
//   and applies the changes: damage through PF2e (its resistances and
//   weaknesses), conditions, swallowing, and afflictions handed to Pseudo Afflictions.

import { playSpecial, darkAttack, darkDamage, hasDarkWindow } from "./special-outcomes.js";
import { harvestEligible, scopedBomb, disarmWeapon, snagCheck } from "./damage-check.js";
import { degreeFrom, allRolled, cardCheck, levelDCOf, cardHTML, damageExtras, endWords, immunityKey, changeLines, createCard, createCastCard, createEffectCard, createModeCard, itemRecord, modifierTarget, parseIdentifier, recordRoll, rollIdentifier, selectorLabel, standInSource, statisticLabel } from "../src/live/card.js";
import { escapeWords } from "../src/live/escape.js";
import { recurringNote, recurringSpec, recurringWords } from "../src/live/recurring.js";
import { immunityApplies, immunityEffect, isImmune } from "../src/live/auras.js";
import { noticeImmunity, TEMPORARY } from "./immunity-notice.js";
import { dropImmuneParts, partImmunities, partImmunityEffect, partImmuneTo, partsEarned, partWords } from "../src/live/part-immunity.js";
import { activityRider, sizeIndex, fitsSize, followUpAsHit, followUpFits, strikeMatches, strikeSlot, strikesFromOptions } from "../src/live/activity.js";
import { pickWays, strikesFor, withRow } from "../src/live/random.js";
import { exposedAgain, pseudoAfflictionSource } from "../src/live/afflictions.js";
import { startZone } from "./zones.js";
import { startConjure, conjureNow } from "./conjure.js";
import { canReact, encounterOf, markUsed, trapStrikes } from "./reactions.js";
import { strikeBuffEffect } from "../src/live/buff.js";
import { damageNote, golemAnswer, hitSetsOff, ownStrikeSetsOff, traitsFit } from "../src/live/reactions.js";
import { distanceFeet } from "../../pf2e-resolution-core/src/model/grid.js";
import { serially } from "./serial.js";
import { chooseSkill, crackedGround, sharedEffect, setUpShared } from "./shared-actions.js";
import { attachPrevious, followShadow, together, wirePrevious } from "./previous.js";
import { chooseDictum, validDictum, bindParasite, splitBond } from "./bond.js";
import { linkedDamage, disrupt, endQi, startShadow, markShadow, shadowHit, raiseFear } from "./linked.js";
import { playField } from "./field-actions.js";
import { playSecret } from "./secret-checks.js";
import { playObject, exitObject } from "./object-actions.js";
import { postMoves, pressMove, pressTeleport, requiredMovesMade } from "./placement.js";
import { playCurse, applyCurse, curseEvent } from "./curses.js";
import { playExposure, plagueReturn } from "./exposure.js";
import { playCapsize } from "./vessel.js";
import { box, gridOf } from "./auras.js";
import { latestReflectable, reflectedState, remainingRange } from "../src/live/reflect.js";
import { applySwallow } from "./swallow.js";
import { applyFloor, applyWhilePersistent, takesPersistent } from "./floors.js";
import { applyAuraCondition } from "./auras.js";
import { noteToGM, rechargeFormula, rechargeWarning, startRecharge } from "./recharge.js";
import { switchesOn, switchWords } from "./sheet-switch.js";
import { isDying, recoverFromDying, revivedNote } from "../../pf2e-resolution-core/scripts/dying-recovery.js";

const MODULE_ID = "pf2e-automatic-ability-resolution";
const CORE_ID = "pf2e-resolution-core";
const AFFLICTIONS = "pseudo-afflictions";
const FLAG = "card";

export const isActiveGM = () => game.users.activeGM?.isSelf ?? game.user.isGM;
export const stateOf = (message) => message?.getFlag?.(MODULE_ID, FLAG) ?? null;

// (2026-12-20, Astra's ability gameplay review.) A GM's press on a card, done by the active GM, one at a time per card (scripts/serial.js):
// another GM's client asks over the module's socket and waits for the answer. With no active GM, or on the active GM, here.
const CHANNEL = `module.${MODULE_ID}`;
const ANSWER_MS = 20000;
// (Re-review 12-22: another GM's press runs on the active GM's client, and some ask there — a square to pick, a confirmation —; the presser waits
// long enough for that, and the active GM is told whose press it is.)
const PRESS_MS = 150000;
const waiting = new Map();
// (Other parts' card controls through the same writer — the swallow damage card's Apply: registerGMAction(name, (message, data) => …).)
const GM_ACTIONS = new Map();
export const registerGMAction = (name, run) => GM_ACTIONS.set(name, run);
// A plan of several ways with at least one card among them (scripts/hazards.js's too: Pungent Cloud's with or without an open flame).
export const modesWithCards = (plan) => plan?.builtin === "modes" && plan.modes.some((mode) => mode.plan && (mode.plan.builtin === "cast-spell" || (mode.plan.builtin && !["no-effect", "modes"].includes(mode.plan.builtin)) || ((mode.plan.trigger?.event ?? "use") === "use" && cardCheck(mode.plan))));
export async function postModeCard({ plan, item, sourceToken, tokens = [], warning = null, hit = null }) {
    // (First save review: the same audience as any card — a hidden source or creature makes the picker the GMs', unnamed.)
    const sourceHidden = hiddenTokenOf(sourceToken);
    const secret = sourceHidden || tokens.some(hiddenTokenOf);
    const state = createModeCard({
        modes: plan.modes.map((mode) => (mode.plan?.builtin === "cast-spell" && mode.plan.spell?.uuid && !mode.plan.spell.name ? { ...mode, name: fromUuidSync(mode.plan.spell.uuid)?.name ?? mode.name } : mode)),
        ability: { name: item.name, uuid: item.uuid },
        source: { actorUuid: item.actor.uuid, tokenUuid: sourceToken?.document?.uuid ?? sourceToken?.uuid ?? null, name: sourceToken?.name ?? item.actor.name },
        targets: tokens.map((token) => targetEntry(token, null)),
        warning: [warning, ...(plan.all || plan.showNotes ? plan.notes ?? [] : [])].filter(Boolean).join(" ") || null,
        all: Boolean(plan.all),
        history: plan.history ?? null,
        hit,
        critical: plan.critical ?? null
    });
    if (secret) state.gmOnly = true;
    if (sourceHidden) state.sourceHidden = true;
    const gms = (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id);
    return ChatMessage.create({ content: cardHTML(state), speaker: sourceHidden ? { alias: "GM" } : ChatMessage.getSpeaker({ actor: item.actor, token: sourceToken ?? undefined }), ...(secret ? { whisper: gms } : {}), flags: { [MODULE_ID]: { [FLAG]: state } } });
}
export function asGM(message, action, targetId, data) {
    const gm = game.users?.activeGM;
    if (!gm || gm.isSelf) return serially(message, () => press(message, action, targetId, data));
    if (!game.socket) return Promise.reject(new Error(`can't reach ${gm.name}, the active GM`));
    const id = foundry.utils.randomID();
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            waiting.delete(id);
            reject(new Error(`no answer from ${gm.name} (anything to pick or confirm appears on their screen); check the card before pressing again`));
        }, PRESS_MS);
        waiting.set(id, (answer) => {
            clearTimeout(timer);
            waiting.delete(id);
            if (answer.error) reject(new Error(answer.error));
            else resolve(null);
        });
        game.socket.emit(CHANNEL, { type: "press", id, messageId: message.id, action, targetId, data });
    });
}
// (2026-12-20, Astra's Ability recheck spec 1: one writer for the other cards too — a hazard's prompt or turn, a reaction offer, a summon
// choice. Any GM's press runs on the active GM's client, where each resource's queue holds; what's the presser's own — their targets, a
// creature they picked — travels with it. registerGMWork(kind, (message, payload) => …); viaActiveGM(kind, message, payload).)
// (Recheck 2, spec 1: a Strike aimed only at a token this client can target — on the scene it's viewing, drawn —, the selection set to
// exactly it and read back, and the GM's own selection put back after. Anything else: refused before a roll or a spend.)
export const aimable = (token) => !!(token?.object && token.parent?.id && token.parent.id === globalThis.canvas?.scene?.id);
// (Recheck 3: one aimed Strike at a time on this client, whatever actor or hazard — the selection is the client's — through its restoring.)
export function aimedAt(token, run) {
    return serially("aim", async () => {
        if (!aimable(token)) throw new Error(`${token?.name ?? "That creature"} isn't on the scene this GM is viewing; nothing was rolled.`);
        const before = [...(game.user.targets ?? [])].map((entry) => entry.document ?? entry);
        try {
            token.object.setTarget(true, { releaseOthers: true, groupSelection: false });
            const now = [...(game.user.targets ?? [])].map((entry) => entry.document ?? entry);
            if (now.length !== 1 || (now[0]?.uuid ?? now[0]?.id) !== (token.uuid ?? token.id)) throw new Error(`${token.name} couldn't be targeted; nothing was rolled.`);
            return await run();
        } finally {
            token.object?.setTarget?.(false, { releaseOthers: true, groupSelection: false });
            for (const entry of before) entry.object?.setTarget?.(true, { releaseOthers: false, groupSelection: true });
        }
    });
}
const GM_WORK = new Map();
export const registerGMWork = (kind, run) => GM_WORK.set(kind, run);
export const __gmWorkForTests = (kind) => GM_WORK.get(kind) ?? null;
export function viaActiveGM(kind, message, payload = {}) {
    const run = GM_WORK.get(kind);
    if (!run) return Promise.reject(new Error(`nothing handles ${kind}`));
    const gm = game.users?.activeGM;
    if (!gm || gm.isSelf) return Promise.resolve().then(() => run(message, { ...payload, fromUser: game.user.id }));
    if (!game.socket) return Promise.reject(new Error(`can't reach ${gm.name}, the active GM`));
    const id = foundry.utils.randomID();
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            waiting.delete(id);
            reject(new Error(`no answer from ${gm.name} (anything to pick or confirm appears on their screen); check the card before pressing again`));
        }, PRESS_MS);
        waiting.set(id, (answer) => {
            clearTimeout(timer);
            waiting.delete(id);
            if (answer.error) reject(new Error(answer.error));
            else resolve(null);
        });
        game.socket.emit(CHANNEL, { type: "work", id, kind, messageId: message.id, payload });
    });
}
function listenForPresses() {
    game.socket?.on(CHANNEL, async (request, senderId) => {
        if (request?.type === "answer") return request.to === game.user.id && waiting.get(request.id)?.(request);
        if (request?.type === "work") {
            if (game.users?.activeGM?.id !== game.user.id) return;
            const sender = game.users.get(senderId ?? request.userId);
            const message = game.messages.get(request.messageId);
            const run = GM_WORK.get(request.kind);
            let error = null;
            if (!sender?.isGM) error = "only a GM can use this control";
            else if (!message) error = "that card isn't there any more";
            else if (!run) error = `nothing handles ${request.kind}`;
            else if (sender.id !== game.user.id) ui.notifications?.info?.(`${sender.name} used a control on a card; anything it needs picked or confirmed asks you here.`);
            if (!error) await Promise.resolve().then(() => run(message, { ...(request.payload ?? {}), fromUser: sender.id })).catch((caught) => (error = caught.message ?? String(caught)));
            game.socket.emit(CHANNEL, { type: "answer", id: request.id, to: sender?.id ?? senderId, error });
            return;
        }
        if (request?.type !== "press" || game.users?.activeGM?.id !== game.user.id) return;
        const sender = game.users.get(senderId ?? request.userId);
        const message = game.messages.get(request.messageId);
        let error = null;
        if (!sender?.isGM) error = "only a GM can use this control";
        else if (!message) error = "that card isn't there any more";
        if (!error && sender.id !== game.user.id) ui.notifications?.info?.(`${sender.name} pressed a control on a card; anything it needs picked or confirmed asks you here.`);
        if (!error) await serially(message, () => press(message, request.action, request.targetId, { ...(request.data ?? {}), fromUser: sender.id })).catch((caught) => (error = caught.message ?? String(caught)));
        game.socket.emit(CHANNEL, { type: "answer", id: request.id, to: sender?.id ?? senderId, error });
    });
}
const owns = (uuid) => {
    try {
        return !!fromUuidSync(uuid)?.testUserPermission?.(game.user, "OWNER");
    } catch {
        return false;
    }
};

let compile = null;
let ready = Promise.resolve();
let basics = () => ({});

// main.js hands over the compiler (with the basic actions) and a promise for them.
export function setUpLivePlay({ compileItem, basicActions, loaded }) {
    compile = compileItem;
    basics = basicActions;
    ready = loaded;
    injectStyles();
    Hooks.on("deleteItem", item => {
        if (isActiveGM() && item.type === "condition") endQi(item).catch(error => console.warn(MODULE_ID, error));
    });
    listenForPresses();
    // (2026-10-29) The physical items PF2e deletes (the last dose of a consumable), for a card posted after: its level for an incapacitation save.
    Hooks.on("deleteItem", (item) => remember(item));
    Hooks.on("updateCombat", (combat, changed) => { if ("turn" in changed || "round" in changed) nextHitTurn(combat); });
    Hooks.on("deleteCombat", (combat) => { for (const [uuid, armed] of pendingNextHit) if (armed.combat?.id === combat.id) pendingNextHit.delete(uuid); });
    // (Recheck 30: the module's "until the end of its turn" effects, retired as that turn ends or the encounter does.)
    Hooks.on("updateCombat", (combat, changed) => { if (("turn" in changed || "round" in changed) && isActiveGM()) retireTurnEffects(combat).catch((error) => console.warn(`${MODULE_ID} | turn-end effects`, error)); });
    // (Recheck 102: a Strike activity's toggle doesn't outlast its turn.)
    Hooks.on("updateCombat", (combat, changed) => { if (("turn" in changed || "round" in changed || "started" in changed) && isActiveGM()) togglesAtTurn(combat).catch((error) => console.warn(`${MODULE_ID} | toggles at turn`, error)); });
    // (Recheck 109: a creature joining an encounter already running — its use from outside one ends.)
    Hooks.on("createCombatant", (combatant) => { if (isActiveGM() && combatant?.parent) retireOutsideWatches(combatant.parent).catch((error) => console.warn(`${MODULE_ID} | a series at an encounter's start`, error)); });
    Hooks.on("updateItem", (item) => { if (isActiveGM() && item?.actor) toggleChanged(item.actor); });
    Hooks.on("deleteCombat", (combat) => { if (isActiveGM()) togglesAtTurn(combat, true).catch((error) => console.warn(`${MODULE_ID} | toggles at turn`, error)); });
    Hooks.on("deleteCombatant", (combatant) => { if (isActiveGM() && combatant?.parent) dropCombatant(combatant).catch((error) => console.warn(`${MODULE_ID} | toggles at turn`, error)); });
    // (Recheck 103: setUpLivePlay already runs at ready — recovery straight away, not on a later ready.)
    if (isActiveGM()) togglesAfterReload().catch((error) => console.warn(`${MODULE_ID} | toggles after reload`, error));
    Hooks.on("deleteCombatant", (combatant) => { if (isActiveGM() && combatant?.parent) retireTurnEffects(combatant.parent, true, combatant).catch((error) => console.warn(`${MODULE_ID} | turn-end effects`, error)); });
    Hooks.on("deleteCombat", (combat) => { if (isActiveGM()) retireTurnEffects(combat, true).catch((error) => console.warn(`${MODULE_ID} | turn-end effects`, error)); });
    Hooks.on("createChatMessage", (message) => {
        if (!isActiveGM()) return;
        recordResult(message).catch((error) => console.error(`${MODULE_ID} | recording a roll`, error));
        cardForAbility(message).catch((error) => console.error(`${MODULE_ID} | ability card`, error));
        cardsForRiders(message).catch((error) => console.error(`${MODULE_ID} | rider card`, error));
        cardsForHitBy(message).catch((error) => console.error(`${MODULE_ID} | hit-by card`, error));
        cardsForTargeted(message).catch((error) => console.error(`${MODULE_ID} | targeted card`, error));
        cardsForGolem(message).catch((error) => console.error(`${MODULE_ID} | golem card`, error));
        cardForSkillAction(message).catch((error) => console.error(`${MODULE_ID} | skill action card`, error));
        spendOffGuard(message).catch((error) => console.error(`${MODULE_ID} | spending off-guard`, error));
        toggleAfterDamage(message).catch((error) => console.error(`${MODULE_ID} | putting a toggle back`, error));
        nextStrikeAfterDamage(message).catch((error) => console.error(`${MODULE_ID} | a released effect`, error));
        counterAfterDamage(message).catch((error) => console.error(`${MODULE_ID} | a series' counter`, error));
        seriesAfterDamage(message).catch((error) => console.error(`${MODULE_ID} | a series' damage`, error));
    });
    // A monster at 0 HP: the abilities that act as it dies (Death Throes, Explosive Death).
    Hooks.on("updateActor", (actor, changed, options) => {
        if (isActiveGM() && changed.system?.attributes?.hp?.value === 0) cardsForDeath(actor).catch((error) => console.error(`${MODULE_ID} | death card`, error));
        // PF2e's damage on it (not its undo): a passive that answers it (Spewing Bile, Diseased Pustules; batch 19).
        if (isActiveGM() && options?.damageTaken > 0 && !options.damageUndo) cardsForDamaged(actor, options.damageTaken).catch((error) => console.error(`${MODULE_ID} | damaged card`, error));
    });
    // A creature's turn starting or ending while a monster holds it (Mind-Numbing Grasp, Wine-Soaked; batch 20).
    Hooks.on("pf2e.startTurn", (combatant) => {
        if (isActiveGM()) cardsForGrabTurn(combatant, "start").catch((error) => console.error(`${MODULE_ID} | grab-turn card`, error));
        // (A monster's permanent condition, back if PF2e lowered it: batch 21.)
        if (isActiveGM() && combatant?.actor) keepPermanent(combatant.actor, false).catch((error) => console.error(`${MODULE_ID} | permanent condition`, error));
    });
    // A condition the monster always has (the zombie's Slow: "permanently Slowed 1 and can't use reactions"), as the encounter starts.
    Hooks.on("combatStart", (combat) => {
        if (!isActiveGM()) return;
        for (const combatant of combat.combatants) if (combatant.actor) keepPermanent(combatant.actor, true).catch((error) => console.error(`${MODULE_ID} | permanent condition`, error));
    });
    Hooks.on("pf2e.endTurn", (combatant) => {
        if (isActiveGM()) cardsForGrabTurn(combatant, "end").catch((error) => console.error(`${MODULE_ID} | grab-turn card`, error));
    });
    setUpShared();
    Hooks.on("renderChatMessageHTML", (message, html) => { wireCard(message, html); wireMirror(message, html); wireSeriesEnd(message, html); wirePrevious(message, html); });
    Hooks.on("updateToken", (token, changes, options) => {
        if (["x","y","elevation","level"].some(key => key in changes)) previousWindows.delete(token.actor?.uuid);
        followShadow(token, changes, options).catch(error => console.error(MODULE_ID, error));
    });
    // The chat log draws the messages already there before "ready": wire those too.
    for (const element of document.querySelectorAll("[data-message-id]")) {
        if (!element.querySelector(".pf2e-aar-card")) continue;
        const message = game.messages.get(element.dataset.messageId);
        wireCard(message, element);
        wireMirror(message, element);
    }
}

// --- Cards ------------------------------------------------------------------

// A target: its actor and token, and for a check, its DC against the statistic.
function targetEntry(token, check) {
    const actor = token.actor;
    const entry = { actorUuid: actor.uuid, tokenUuid: token.document?.uuid ?? token.uuid ?? null, name: token.name ?? actor.name };
    // (Batch 290, Feather Strike: an attack at its own bonus against AC — the armor class itself.)
    // (2026-10-27, Mindsponge: a fixed DC, the same for every target.)
    if (check?.kind === "check" && check.levelDC) entry.dc = levelDCOf(actor.level, check.levelDC.adjustment);
    else if (check?.kind === "check") entry.dc = !check.against && Number.isFinite(check.dc) ? check.dc : actor.getStatistic?.(check.against)?.dc?.value ?? (check.against === "ac" ? actor.armorClass?.value ?? null : null);
    return entry;
}

// A target of an effect card: on the user's side or not (its token's disposition).
function effectTarget(token, sourceToken) {
    const disposition = (token.document ?? token).disposition;
    return { actorUuid: token.actor.uuid, tokenUuid: token.document?.uuid ?? token.uuid ?? null, name: token.name ?? token.actor.name, allied: !!sourceToken && disposition === (sourceToken.document ?? sourceToken).disposition };
}

// The immunity flags of a creature's Effects that haven't run out (PF2e may leave an expired one if it doesn't remove them itself).
export const immunityFlags = (actor) => (actor?.itemTypes?.effect ?? []).filter((effect) => !(effect.isExpired ?? effect.system?.expired)).map((effect) => effect.flags?.[MODULE_ID]);

// (2026-10-25, for the item module: moveFrom — a token uuid its pushes and pulls are measured from instead of the source's: Dispersing
// Bullet's from the creature its Strike hit.)
export async function postCard({ plan, item, sourceActor, sourceToken, tokens, rider = null, cause = null, aura = null, warning = null, moveFrom = null, zone = null, gmOnly = false, sourceHidden = false, stageOf = null }) {
    const check = cardCheck(plan);
    if (!check) return null;
    // (2026-10-20: a temporary immunity — trigger.immunity —: the creatures already immune left out, and the card says so; none left, a
    // note for the GM. Zones, auras and other modules' cards alike.)
    const immunity = plan?.trigger?.immunity;
    // (Recheck 113: one key everywhere — card.js immunityKey: the immunity's slug, the ability's, or its name's.)
    const key = immunity ? immunityKey(plan, item?.name) : null;
    const immune = key ? tokens.filter((token) => token?.actor && isImmune(immunityFlags(token.actor), { slug: key, source: immunity.against === "all" ? null : sourceActor.uuid })) : [];
    if (immune.length) {
        tokens = tokens.filter((token) => !immune.includes(token));
        // (Recheck 112: a hidden one's name to the GMs only — the core's notice — never on the card.)
        const shown = immune.filter((token) => !hiddenTokenOf(token));
        const said = shown.length ? `${shown.map((token) => token.name).join(", ")} ${shown.length === 1 ? "is" : "are"} immune: ${item.name}.` : null;
        // (2026-11-11: the GM told for each, the core's immunity notice.)
        for (const token of immune) noticeImmunity({ actor: token.actor, token, blocked: item.name, why: TEMPORARY });
        if (!tokens.length) return null;
        warning = [warning, said].filter(Boolean).join(" ") || null;
    }
    // (2026-10-27: an immunity to one part of it — trigger.partImmunity, src/live/part-immunity.js —: said on the card; Apply leaves that part out.)
    const parts = partImmunities(plan, item?.name);
    const partly = parts.flatMap((part) => tokens.filter((token) => token?.actor && partImmuneTo(immunityFlags(token.actor), part, sourceActor.uuid)).map((token) => `${token.name} ${partWords(part, item.name)}`));
    if (partly.length) warning = [warning, `${partly.join("; ")}.`].filter(Boolean).join(" ");
    // (Pilot: "any non-boggard" — that kind left off the card, and said; a plan's notes for the GM on its card when it asks.)
    // (Recheck 8: a hidden one left out is named to the GMs only; Umbral Veil's "Creatures with greater darkvision are immune": left out the same way.)
    const leftOut = [];
    if (plan.exceptTrait) leftOut.push(...tokens.filter((token) => (token?.actor?.system?.traits?.value ?? []).includes(plan.exceptTrait)).map((token) => [token, plan.exceptTrait]));
    if (plan.immuneSense) leftOut.push(...tokens.filter((token) => sensesOf(token?.actor).includes(plan.immuneSense)).map((token) => [token, plan.immuneSense.replace(/-/g, " ")]));
    if (leftOut.length) {
        tokens = tokens.filter((token) => !leftOut.some(([out]) => out === token));
        const shown = leftOut.filter(([token]) => !hiddenTokenOf(token));
        if (shown.length) warning = [warning, `${shown.map(([token, why]) => `${token.name} left out (${why})`).join("; ")}.`].filter(Boolean).join(" ");
        const secretOnes = leftOut.filter(([token]) => hiddenTokenOf(token));
        if (secretOnes.length) await noteToGM(sourceActor, sourceToken, [`<strong>${item.name}</strong>: ${secretOnes.map(([token, why]) => `${token.name} left out (${why})`).join("; ")}.`]).catch(() => null);
        if (!tokens.length) return null;
    }
    // (Its notes once — the use path may have put them in already.)
    if (plan.showNotes && plan.notes?.length) warning = [warning, ...plan.notes.filter((note) => !String(warning ?? "").includes(note))].filter(Boolean).join(" ");
    const record = Number.isFinite(Number(item?.level)) ? itemRecord({ type: "consumable", ...item, level: Number(item.level) }) : await itemRecordOf(item?.uuid);
    // (Recheck 17: the printed words kept off the card's flags too — they go to the GMs in their own whisper below.)
    const { gmText, ...cardPlan } = plan;
    const state = createCard({
        plan: cardPlan,
        ability: { name: item.name, uuid: item.uuid, ...(record ? { item: record } : {}) },
        source: { actorUuid: sourceActor.uuid, tokenUuid: sourceToken?.document?.uuid ?? sourceToken?.uuid ?? null, name: sourceToken?.name ?? sourceActor.name },
        targets: tokens.map((token) => targetEntry(token, check)),
        rider,
        cause,
        aura,
        warning,
        moveFrom,
        zone
    });
    // (2026-12-20, Astra's full Ability review standards 3: a card with a GM-hidden source or creature on it is the GMs' — whispered, its
    // speaker not named — so no hidden name reaches the players.)
    // (Recheck 4: a source hidden on an earlier card — its token since gone — stays hidden here: sourceHidden carried in.)
    const hiddenSource = Boolean(sourceHidden || hiddenTokenOf(sourceToken));
    // (Re-review 12-22: a secret check — PF2e's secret trait — on a card the players can read kept its result only behind a display filter,
    // with the result in the message's content and flags all the same; its card is now the GMs', as a hidden creature's is — a save's owners
    // get the mirror card to roll on, showing only "rolled" —, and the players a line that it was used.)
    const secretTrait = Boolean(state.check?.secret) && !(gmOnly || hiddenSource || tokens.some(hiddenTokenOf));
    const secret = gmOnly || hiddenSource || tokens.some(hiddenTokenOf) || secretTrait;
    if (secret && (plan.previous === "bond" || plan.special || plan.fieldAction || plan.brutalDisarm || plan.snagPenalty || plan.painfulWound || plan.dirtyBomb)) state.check.secret = true;
    if (secret) state.gmOnly = true;
    if (stageOf) state.stageOf = stageOf;
    // (Recheck 3: the source's being hidden kept on the card — its token gone later, the card still doesn't name it.)
    if (hiddenSource) state.sourceHidden = true;
    const gms = (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id);
    const card = await ChatMessage.create({
        content: cardHTML(state),
        speaker: secret && hiddenSource ? { alias: "GM" } : ChatMessage.getSpeaker({ actor: sourceActor, token: sourceToken ?? undefined }),
        ...(secret ? { whisper: gms } : {}),
        flags: { [MODULE_ID]: { [FLAG]: state } }
    });
    if (secretTrait && card?.id && state.check?.kind !== "save") await Promise.resolve(ChatMessage.create({ content: `<p><strong>${htmlEscape(item?.name ?? plan.source?.name ?? "")}</strong>: rolled in secret by the GM.</p>`, speaker: ChatMessage.getSpeaker({ actor: sourceActor, token: sourceToken ?? undefined }) })).catch(() => null);
    if (secret && !plan.defender && card?.id && state.check?.kind === "save") await postSaveMirror(card, state, tokens, gms, Boolean(state.sourceHidden)).catch((error) => console.warn(`${MODULE_ID} | save mirror`, error));
    // (Recheck 16, save assist: the printed words, whole, to the GMs alone — beside the card, never on it.)
    if (card?.id && gmText) {
        const words = String(gmText).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
        const gmIds = gms?.length ? gms : (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id);
        await Promise.resolve(ChatMessage.create({ content: `<p><strong>${htmlEscape(item?.name ?? plan.source?.name ?? "")}</strong>, as printed — for the GM:</p><p>${words}</p>`, speaker: { alias: "GM" }, whisper: gmIds })).catch(() => null);
    }
    return card;
}

// (2026-12-20, Astra's full Ability review standards 3: a GM-only card's visible, player-owned targets still roll their own saves — a
// companion card whispered to their owners and the GMs, with their rows only and no hidden name on it; each roll lands on the GM's card
// by its identifier. The GMs roll from their own card: no buttons for them here.)
const SAFE_SAVE_TRAITS = new Set(["incapacitation", "fear", "mental", "emotion", "poison", "disease", "curse", "death", "auditory", "visual", "linguistic", "olfactory", "illusion", "enchantment", "charm", "sleep", "possession", "polymorph", "magical", "arcane", "divine", "occult", "primal", "spell", "acid", "cold", "electricity", "fire", "sonic", "force", "vitality", "void", "spirit", "mental", "light", "darkness", "water", "air", "earth", "metal", "wood"]);
// (Recheck 28: the save's safe traits — the words bonuses key on — one set for the GM's roll and the owner's.)
const saveTraitsOf = (state) => [...new Set([...(state.plan?.traits ?? []), ...(state.ability?.item?.traits ?? []), ...(state.check?.traits ?? [])])].filter((trait) => SAFE_SAVE_TRAITS.has(trait));
// (Recheck 27/28: a spell a hazard cast — its effect level set from the cast rank.)
const castLevelSet = (state) => Number.isFinite(state?.castRank) && Number.isFinite(state?.check?.effectLevel);

async function postSaveMirror(card, state, tokens, gms, sourceHidden) {
    const visible = new Set(tokens.filter((token) => !hiddenTokenOf(token)).map((token) => token.document?.uuid ?? token.uuid));
    const rows = state.targets.filter((target) => visible.has(target.tokenUuid));
    const owners = (target) => (game.users?.filter?.((user) => !user.isGM && fromUuidSync?.(target.actorUuid)?.testUserPermission?.(user, "OWNER")) ?? []).map((user) => user.id);
    const playerRows = rows.filter((target) => owners(target).length);
    if (!playerRows.length) return null;
    const whisper = [...new Set([...gms, ...playerRows.flatMap(owners)])];
    // (Recheck standards 1: an incapacitation save's effect level, worked out here as PF2e does — a spell's twice its rank, an item's level,
    // else its source's — and carried as a number only, so the owner's roll is adjusted without naming the source.)
    const check = { ...state.check };
    // (Recheck 27: a cast card's effect level, set from its cast rank, kept.)
    if (check.incapacitation && !castLevelSet(state)) {
        const item = itemOnly(state.ability.uuid ? await fromUuid(state.ability.uuid).catch(() => null) : null);
        const sourceActor = state.source.actorUuid ? await fromUuid(state.source.actorUuid).catch(() => null) : null;
        const level = item?.isOfType?.("spell") ? 2 * Number(item.rank) : Number.isFinite(Number(item?.level)) && item?.isOfType?.("physical") ? Number(item.level) : Number.isFinite(Number(state.ability.item?.level)) ? Number(state.ability.item.level) : Number(sourceActor?.level);
        if (Number.isFinite(level)) check.effectLevel = level;
    }
    // (Recheck 2, standards 4: the save's traits that bonuses key on — fear, mental, poison… — carried as words only, onto the owner's
    // stand-in item; nothing naming the source.)
    const traits = saveTraitsOf(state);
    if (traits.length) check.traits = traits;
    // (Recheck 33: the printed save options — "area-effect" — as words, so the owner's roll carries what the GM's does.)
    const saveOptions = [...(state.check.rollOptions ?? []), ...(state.plan?.saveOptions ?? [])].filter((option) => /^(?:area-effect|inflicts:[a-z-]+|item:trait:[a-z-]+)$/.test(option));
    if (saveOptions.length) check.rollOptions = [...new Set(saveOptions)];
    // (Recheck 3: a row already rolled — kept through a retarget — is made "rolled", no button: one renderer for making and refreshing.)
    const targets = playerRows.map((target) => ({ id: target.id, name: target.name, actorUuid: target.actorUuid, tokenUuid: target.tokenUuid, done: target.degree ? "rolled" : null }));
    const phase = state.status !== "open" ? "resolved" : targets.every((row) => row.done) ? "rolled" : "open";
    const mirror = { cardId: card.id, ability: { name: state.ability.name }, source: { name: sourceHidden ? "A hidden creature" : state.source.name }, check, targets, phase, ...(phase !== "open" ? { closed: true } : {}) };
    const content = mirrorHTML(mirror, targets, phase);
    const made = await ChatMessage.create({ content, whisper, speaker: { alias: sourceHidden ? "GM" : state.source.name }, flags: { [MODULE_ID]: { saveMirror: mirror } } });
    if (made?.id) await Promise.resolve(card.update?.({ [`flags.${MODULE_ID}.${FLAG}.mirrorId`]: made.id })).catch(() => null);
    return made;
}

// (Recheck standards 3: the companion kept in step with the GM's card — a row rolled or gone, or the card applied: its button off — on the
// active GM's client after each change to the card.)
function mirrorHTML(flag, rows, phase) {
    const label = statisticLabel(flag.check.statistic);
    return `<section class="pf2e-aar-card pf2e-aar-mirror"><p><strong>${htmlEscape(flag.ability.name)}</strong> — ${htmlEscape(flag.source.name)}: ${htmlEscape(label)} ${flag.check.statistic === "flat" ? "check" : "save"}, DC ${Number(flag.check.dc) || "?"}.</p>${rows.map((row) => `<p>${htmlEscape(row.name)} ${phase === "resolved" ? "<em>resolved</em>" : row.done ? `<em>${htmlEscape(row.done)}</em>` : `<button type="button" data-aar-mirror-roll data-target-id="${htmlEscape(row.id)}">Roll ${htmlEscape(label)}${flag.check.purpose ? ` ${htmlEscape(flag.check.purpose)}` : ""}</button>`}</p>`).join("")}</section>`;
}
async function refreshMirror(card) {
    const state = stateOf(card);
    const mirror = state?.mirrorId ? game.messages?.get?.(state.mirrorId) : null;
    const flag = mirror?.flags?.[MODULE_ID]?.saveMirror;
    if (!flag) return;
    const open = state.status === "open";
    const rows = flag.targets.map((target) => {
        const now = state.targets.find((entry) => entry.id === target.id);
        return { ...target, done: !now ? "no longer a target" : now.degree ? "rolled" : null };
    });
    // (Recheck 2: one explicit phase — open, all rolled, resolved — so an Apply after every row rolled still rewrites it.)
    const phase = !open ? "resolved" : rows.every((row) => row.done) ? "rolled" : "open";
    const closed = phase !== "open";
    if (flag.phase === phase && rows.every((row, index) => row.done === (flag.targets[index].done ?? null))) return;
    const content = mirrorHTML(flag, rows, phase);
    await Promise.resolve(mirror.update({ content, [`flags.${MODULE_ID}.saveMirror.targets`]: rows, [`flags.${MODULE_ID}.saveMirror.phase`]: phase, ...(closed ? { [`flags.${MODULE_ID}.saveMirror.closed`]: true } : {}) })).catch(() => null);
}

function wireMirror(message, html) {
    const mirror = message.flags?.[MODULE_ID]?.saveMirror;
    if (!mirror) return;
    for (const button of html.querySelectorAll("[data-aar-mirror-roll]")) {
        if (button.dataset.aarWired) continue;
        button.dataset.aarWired = "true";
        const target = mirror.targets.find((entry) => entry.id === button.dataset.targetId);
        if (game.user.isGM || !target || !owns(target.actorUuid)) { button.remove(); continue; }
        button.addEventListener("click", async (event) => {
            event.preventDefault();
            button.disabled = true;
            try {
                // (The GM's card isn't on this client: the roll made from the mirror's copy of its check, with the card's identifier.)
                const flagged = { ...mirror, source: { actorUuid: null, name: mirror.source.name }, plan: null, targets: mirror.targets };
                const result = await rollTarget({ id: mirror.cardId, getFlag: () => flagged, flags: { [MODULE_ID]: { [FLAG]: flagged } } }, target);
                if (!result) { button.disabled = false; ui.notifications?.warn?.(`${mirror.ability.name}: no roll was made; roll again.`); }
            } catch (error) {
                ui.notifications.error(`${mirror.ability.name}: ${error.message}`);
                button.disabled = false;
            }
        });
    }
}

// (2026-10-29) The item a card is for, as a record (src/live/card.js itemRecord): the live one, else one PF2e deleted this session. postCard's
// item may give its own level (and type, traits) instead.
const GONE = new Map();
function remember(item) {
    const record = itemRecord(item);
    if (!record || !item.uuid) return;
    GONE.set(item.uuid, record);
    if (GONE.size > 200) GONE.delete(GONE.keys().next().value);
}
async function itemRecordOf(uuid) {
    if (!uuid) return null;
    const live = await fromUuid(uuid).catch(() => null);
    return itemRecord(live) ?? GONE.get(uuid) ?? null;
}

// A card turned back (2026-10-27, the item module's Cayden's Tankard and Scale of Igroon; src/live/reflect.js): plan.reflect { trait?, kinds?,
// of: "targeting-user", to: "creator" | "chosen" } — the latest open save or attack card at the user taken; the same check (its DC, rows,
// damage, traits) posted at its source alone ("creator", the card counteracted for all its targets) or at the creatures the presser targets
// within what's left of its range ("chosen", the user out of the card). On the active GM's client: api.live.reflect({ plan, item,
// userToken, targets }). → { from, card, at: [names], beyond: [names] } or null when no card was found.
export async function reflectCard({ plan, item, userToken, targets = [] }) {
    const reflect = plan?.reflect;
    const user = userToken?.document ?? userToken;
    if (!reflect || !user?.actor) return null;
    const who = { actorUuid: user.actor.uuid, tokenUuid: user.uuid, name: user.name };
    const cards = (game.messages?.contents ?? []).map((message) => ({ id: message.id, state: message.getFlag?.(MODULE_ID, FLAG) })).filter((entry) => entry.state);
    const found = latestReflectable(cards, reflect, who);
    if (!found) {
        await noteToGM(item.actor, user, [`<strong>${item.name}</strong>: no open card${reflect.trait ? ` of a ${[reflect.trait].flat().join(" or ")} effect` : ""} targets ${user.name}; resolve it by hand.`]);
        return null;
    }
    const message = game.messages.get(found.id);
    const state = found.state;
    const sourceActor = await fromUuid(state.source.actorUuid).catch(() => null);
    const sourceToken = state.source.tokenUuid ? await fromUuid(state.source.tokenUuid).catch(() => null) : null;
    const scene = user.parent;
    const grid = scene ? gridOf(scene) : null;
    const apart = (a, b) => (grid && a && b && a.parent === b.parent ? distanceFeet(box(a, grid.size), box(b, grid.size), grid) : 0);
    let at = [];
    let beyond = [];
    let remaining = null;
    if (reflect.to === "creator") {
        if (sourceToken) at = [sourceToken];
    } else {
        const chosen = [...targets].map((token) => token?.document ?? token).filter((token) => token?.actor && token.uuid !== user.uuid);
        if (!chosen.length) throw new Error(`${item.name}: target the creatures to turn it back at.`);
        remaining = remainingRange(state.plan, apart(sourceToken, user));
        at = chosen.filter((token) => apart(user, token) <= remaining);
        beyond = chosen.filter((token) => !at.includes(token));
    }
    const names = at.map((token) => token.name);
    const reach = Number.isFinite(remaining) ? ` within its remaining ${remaining} feet` : "";
    const line = reflect.to === "creator"
        ? `Counteracted for all its targets: ${user.name}'s ${item.name} turned it back on ${state.source.name}${at.length ? "" : " (not on the scene: roll its save by hand)"}.`
        : `${user.name}'s ${item.name} reflected it${names.length ? ` at ${names.join(", ")}` : ""}${reach}${beyond.length ? `; out of reach: ${beyond.map((token) => token.name).join(", ")}` : ""}.`;
    let created = null;
    if (at.length) {
        const made = createCard({ plan: state.plan, ability: { name: `${state.ability.name} (reflected)`, uuid: state.ability.uuid, ...(state.ability.item ? { item: state.ability.item } : {}) }, source: state.source, targets: at.map((token) => targetEntry(token.object ?? token, state.check)), warning: `Reflected by ${user.name}'s ${item.name}: the same DC and results.` });
        const next = { ...made, check: state.check, ...(state.actions !== undefined ? { actions: state.actions } : {}), ...(state.damageType ? { damageType: state.damageType } : {}) };
        created = await ChatMessage.create({ content: cardHTML(next), speaker: ChatMessage.getSpeaker({ actor: sourceActor ?? undefined, token: sourceToken ?? undefined }), flags: { [MODULE_ID]: { [FLAG]: next } } });
    }
    const left = reflectedState(state, { user: who, to: reflect.to, line });
    await message.update({ content: cardHTML(left), [`flags.${MODULE_ID}.${FLAG}`]: left });
    return { from: message.id, card: created?.id ?? null, at: names, beyond: beyond.map((token) => token.name) };
}

// A basic maneuver a reaction answers with (batch 88: Ripping Disarm's Disarm, Absorb Weapon's): PF2e's action as a card on that creature,
// its penalty or bonus on the check.
export async function postSkillCard({ skill, shift = 0, item, sourceActor, sourceToken, tokens, lock = false }) {
    const basic = basics()?.[skill];
    if (!basic?.resolution?.check) return null;
    const plan = shift ? { ...basic, resolution: { ...basic.resolution, check: { ...basic.resolution.check, bonus: { value: (Number(basic.resolution.check.bonus?.value) || 0) + shift, type: "circumstance" } } } } : basic;
    return postCard({ plan: lock ? { ...plan, lockTargets: true } : plan, item, sourceActor, sourceToken, tokens, cause: "reaction" });
}

// A PF2e effect a reaction gives (batch 82: Brutal Rally to its allies, Curl Up to itself): its effect card on those creatures, with
// the GM's Apply.
export async function postEffectCard({ plan, item, sourceActor, sourceToken, tokens }) {
    const state = createEffectCard({
        plan,
        ability: { name: item.name, uuid: item.uuid },
        source: { actorUuid: sourceActor.uuid, tokenUuid: sourceToken?.document?.uuid ?? sourceToken?.uuid ?? null, name: sourceToken?.name ?? sourceActor.name },
        targets: tokens.map((token) => effectTarget(token, sourceToken))
    });
    if (!state) return null;
    return ChatMessage.create({ content: cardHTML(state), speaker: ChatMessage.getSpeaker({ actor: sourceActor, token: sourceToken ?? undefined }), flags: { [MODULE_ID]: { [FLAG]: state } } });
}

// A monster's or a hazard's ability, used from its sheet (PF2e's own message for the action).
/** The targets of whoever used it: another user's, as they stand — an empty selection stays empty, never this GM's targets in its place
 * (Astra's 12-22 recheck 3) —; this client's own use, null (this client's targets). */
export function authorTargets(message, user) {
    const author = message?.author ?? null;
    return author && author.id !== user?.id ? [...(author.targets ?? [])].filter(Boolean) : null;
}

async function cardForAbility(message) {
    if (message.flags?.pf2e?.context?.type || stateOf(message)) return;
    const origin = message.flags?.pf2e?.origin;
    if (origin?.type !== "action" || !origin.uuid) return;
    const item = await fromUuid(origin.uuid);
    if (!item?.actor || !["npc", "hazard"].includes(item.actor.type)) return;
    await ready;
    const plan = compile(item);
    if ((plan?.dictum || plan?.previous || plan?.sharedAction) && !message.token && (message.speaker?.token || item.actor.getActiveTokens(true, true).length !== 1))
        return ui.notifications.warn("Use this from the token that made the Strike.");
    if (plan?.objectAction && !message.token && (message.speaker?.token || item.actor.getActiveTokens(true, true).length !== 1))
        return ui.notifications.warn("Use the ability from the source token so the object is measured on its scene.");
    if (plan?.builtin === "capsize" && !message.token && (message.speaker?.token || item.actor.getActiveTokens(true, true).length !== 1)) {
        ui.notifications.warn("Use Capsize from the attacking token so its position is known.");
        return;
    }
    if ((plan?.special || plan?.nightmare || plan?.fieldAction || plan?.howl || plan?.builtin === "end-stare" || plan?.damageStrike || plan?.brutalDisarm || plan?.painfulWound || plan?.snagPenalty) && !message.token &&
        (message.speaker?.token || item.actor.getActiveTokens(true, true).length !== 1))
        return ui.notifications.warn("Use the ability from its acting token.");
    const sourceToken = message.token ?? item.actor.getActiveTokens(true, true)[0] ?? null;
    // (Re-review 12-22: this runs on the active GM's client; the targets are those of whoever used it — an assistant GM, a player who owns the
    // creature — as card presses already are. Foundry keeps every user's targets on each client. None: this client's, as before.)
    const targets = authorTargets(message, game.user);
    // A random effect table (batch 255): its die rolled in chat, the way it picks played as the ability; a bomb's table, its row
    // the Strike's results on a hit; random Strikes, the ones the dice give, for the GM to roll from the sheet.
    if (plan?.builtin === "modes" && plan.random) {
        // (Recheck 46, Pick a Card: its one adjacent living creature first, before anything's drawn; each card then on it alone.)
        const drawn = plan.recipient ? (targets ?? [...(game.user.targets ?? [])]) : null;
        if (drawn) {
            const refusal = recipientRefusal(plan, item.name, sourceToken, drawn);
            if (refusal) { ui.notifications?.warn?.(refusal); return; }
        }
        const rolls = [];
        const picks = await pickWays(plan, async (formula) => {
            const roll = await new Roll(formula).evaluate();
            rolls.push(roll);
            return roll.total;
        });
        await rollsToChat(item, sourceToken, rolls, [...picks.map(({ face, way }) => `${face}: ${way?.name?.replace(/^[\d–-]+:\s*/, "") ?? "nothing happens"}`), ...(plan.notes ?? [])], { secret: Boolean(plan.random.gm) });
        for (const { way } of picks) {
            if (way?.plan && drawn) await playAbility(item, { ...way.plan, lockTargets: true }, sourceToken, drawn);
            else if (way?.plan) await playAbility(item, way.plan, sourceToken, targets);
            else if (way?.notes?.length && !way.again) await noteToGM(item.actor, sourceToken, [`<strong>${item.name}</strong>: ${way.notes.join(" ")}`]);
        }
        return;
    }
    if (plan?.builtin === "strike-activity" && plan.randomOnHit) {
        const roll = await new Roll(plan.randomOnHit.formula).evaluate();
        const rowed = withRow(plan, roll.total);
        await rollsToChat(item, sourceToken, [roll], [`${roll.total}: ${rowed.rowName ?? "nothing"}`]);
        return playAbility(item, rowed, sourceToken, targets);
    }
    if (plan?.builtin === "random-strikes") {
        const rolls = await Promise.all(Array.from({ length: plan.times ?? 1 }, () => new Roll(plan.formula).evaluate()));
        const strikes = strikesFor(plan, rolls.map((roll) => roll.total));
        await rollsToChat(item, sourceToken, rolls, strikes.map((strike, index) => `${rolls[index].total}: ${strike ? `a ${strike} Strike` : "nothing"}`));
        const made = strikes.filter(Boolean);
        const words = made.length === 2 && made[0] === made[1] ? `two ${made[0]} Strikes` : made.map((strike) => `a ${strike} Strike`).join(" and ");
        await noteToGM(item.actor, sourceToken, [`<strong>${item.name}</strong>: ${made.length ? `${words}${made.length > 1 && made[0] !== made[1] ? ", in either order" : ""} — roll ${made.length > 1 ? "them" : "it"} from the sheet.` : "no Strike this time."}`]);
        return;
    }
    return playAbility(item, plan, sourceToken, targets);
}

// The dice a random table rolled, in chat: each roll and what it picked.
// (Recheck 46: a roll printed for the GM (/gmr), or by a hidden creature — whispered to the GMs; a hidden one's name off the speaker.)
async function rollsToChat(item, sourceToken, rolls, lines, { secret = false } = {}) {
    const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
    if (!rolls.length) return;
    const hidden = hiddenTokenOf(sourceToken);
    const gms = (game.users ?? []).filter((user) => user.isGM).map((user) => user.id);
    await ChatMessage.create({ speaker: hidden ? { alias: "GM" } : ChatMessage.getSpeaker({ actor: item.actor, token: sourceToken ?? undefined }), flavor: `<strong>${escape(item.name)}</strong>: ${lines.map(escape).join("; ")}`, rolls, ...(secret || hidden ? { whisper: gms, blind: true } : {}) });
}

// A monster's or a hazard's ability as compiled (or the way a random table picked): its card, its effect, its note.
// targets: the tokens it's aimed at, the user's own when not given (2026-10-30: the feat module's character feats, at the targets their
// player had, which it records on the message).
export async function playAbility(item, plan, sourceToken, targets = null, { budget = null } = {}) {
    // (Recheck 106: its sheet's own broad switch already on — Hit 'Em Hard's die, For Nirmathas!'s −2 come from the sheet; no module die, no "add it".)
    if (plan?.builtin === "strike-activity" && plan.sheetToggle && toggleOn(item?.actor, plan.sheetToggle.domain, plan.sheetToggle.option)) plan = presetSheetPlan(plan, item);
    // (Recheck 64, Perverse Prayer's Sustain from the sheet: in an encounter it's the creature's reaction — the same queue and budget as its offers;
    // none left, nothing posted; spent only once its card is posted.)
    // (Recheck 65: the encounter the source token itself is in; the targets as pressed, captured before the queue and found again inside it;
    // the same eligibility as its offers — alive, above 0 HP, a reaction left.)
    const encounter = !budget && (plan?.trigger?.sustain || plan?.special || plan?.fieldAction) && plan.trigger?.reaction && item?.actor && sourceToken ? encounterOf(sourceToken) : null;
    if (encounter) {
        const pressed = [...(targets ?? game.user.targets ?? [])].filter(Boolean).map((token) => token?.document?.uuid ?? token?.uuid).filter(Boolean);
        return serially(`reaction:${item.actor.uuid}`, async () => {
            // (Recheck 66: still in that same started encounter when its turn in the queue comes — otherwise cancelled, nothing spent.)
            const still = encounterOf(sourceToken);
            if (!still || still.id !== encounter.id || !still.started) {
                ui.notifications?.warn?.(`${item.name}: ${sourceToken?.name ?? item.actor.name} is no longer in that encounter; nothing was spent — use it again if it applies.`);
                return;
            }
            if (!canReact(item.actor, item.name)) {
                ui.notifications?.warn?.(`${item.name}: ${sourceToken?.name ?? item.actor.name} can't react now (no reaction left, or at 0 Hit Points).`);
                return;
            }
            const found = [];
            for (const uuid of pressed) {
                const doc = await Promise.resolve(fromUuid(uuid)).catch(() => null);
                if (doc) found.push(doc.object ?? doc);
            }
            if (found.length !== pressed.length) {
                ui.notifications?.warn?.(`${item.name}: a creature it was aimed at isn't on the scene any more.`);
                return;
            }
            return playAbility(item, plan, sourceToken, found, { budget: still });
        });
    }
    // (Recheck 8: Foundry's UserTargets is a Set — one array for every check below.)
    // (Recheck 14: each creature once, however it was passed.)
    let chosenTargets = [...new Map([...(targets ?? game.user.targets ?? [])].filter(Boolean).map((token) => [token?.document?.uuid ?? token?.uuid ?? token?.id ?? token, token])).values()];
    // (Recheck 9: any other ability it uses comes between — a "last action was a Strike that hit" no longer holds.)
    // (Recheck 45: Ripping Grab reads the one just before — kept here, the map cleared all the same.)
    const priorStrike = lastStrikes.get(item?.actor?.uuid) ?? null;
    const windowBefore = previousWindows.get(item?.actor?.uuid);
    previousWindows.delete(item?.actor?.uuid);
    if (!plan?.trigger?.followUp) lastStrikes.delete(item?.actor?.uuid);
    // (Recheck 105: another of its abilities ends a series of Strikes still open — Thunderous Tail stopped early.)
    if (item?.actor?.uuid && pendingActivities.get(item.actor.uuid)?.plan?.series && plan?.builtin !== "strike-activity") await retirePending(item.actor.uuid);
    if (plan?.linkedQi && toggleOn(item.actor, "damage", "disrupt-qi")) return ui.notifications.warn("Turn off the sheet's Disrupt Qi switch before using its card, to avoid duplicate damage.");
    if (plan?.bodyStrike) return bodyCard(item, plan, sourceToken, chosenTargets);
    if (plan?.builtin === "special-outcome") {
        if (!isActiveGM()) return;
        const made = await playSpecial({ item, plan, source: sourceToken, targets: chosenTargets, encounter: encounterOf,
            refusal: recipientRefusal, post: postCard, timedCondition, usesThisRound });
        if (made && budget && plan.trigger?.reaction) await markUsed(item.actor,sourceToken.document ?? sourceToken,item.name,budget);
        return made;
    }
    if (plan?.fieldAction || plan?.builtin === "end-stare") {
        if (!isActiveGM()) return;
        const made = await playField({
            item, plan, source: sourceToken, targets: chosenTargets, refusal: recipientRefusal, post: postCard,
            tell: noteToGM, around: areaRecipients, sameLevel, setCondition, timedCondition, encounter: encounterOf
        });
        if (budget && made?.id && plan.trigger?.reaction) await markUsed(item.actor, sourceToken.document ?? sourceToken, item.name, budget);
        return made;
    }
    if (plan?.builtin === "secret-check") return isActiveGM() ? playSecret(item, plan, chosenTargets, sourceToken) : null;
    if (plan?.previous) {
        if (!isActiveGM()) return;
        const quake = plan.previous === "quake";
        const ready = await previousUse(item, plan, sourceToken, quake ? [] : chosenTargets, priorStrike, windowBefore);
        if (!ready) return;
        plan = ready.plan;
        if (quake) {
            const tokens = areaRecipients(plan, sourceToken) ?? [];
            const bound = tokens.map(t => [uuidOf(t), t.actor.uuid]);
            await crackedGround(sourceToken, item, plan.targeting.area, gmConfirms);
            if (!tokens.length) return;
            const live = await Promise.all(bound.map(([uuid]) => fromUuid(uuid)));
            if ((await tokenActor(uuidOf(sourceToken)))?.uuid !== item.actor.uuid || live.some((t,i) => t?.actor?.uuid !== bound[i][1]))
                return ui.notifications.warn("The creatures changed during the terrain preview. Resolve the shockwave by hand.");
            return postCard({ plan, item, sourceActor: item.actor, sourceToken, tokens: live });
        }
        chosenTargets = [ready.target];
        if (plan.previous !== "flay") return postCard({ plan, item, sourceActor: item.actor, sourceToken, tokens: chosenTargets });
    }
    if (plan?.sharedAction) {
        if (!isActiveGM() || !sourceToken) return ui.notifications.warn("Use this from its token.");
        const bindings = [sourceToken, ...chosenTargets].map(t => [uuidOf(t), t.actor?.uuid]);
        const check = () => recipientRefusal(plan, item.name, sourceToken, chosenTargets);
        if (plan.limit && chosenTargets.length > plan.limit) return ui.notifications.warn("Choose up to four creatures.");
        const refused = check();
        if (refused) return ui.notifications.warn(refused);
        if (plan.sharedAction === "deck" && !await gmConfirms(item.name, "Is the manifestation on the deck of the Unsinkable, with all and only its foes aboard targeted?")) return;
        if (plan.sharedAction === "talk") {
            const statistic = await chooseSkill(plan.skills);
            if (!statistic) return;
            plan = { ...plan, talkUse: { id: foundry.utils.randomID(), actors: chosenTargets.map(t => t.actor.uuid) },
                resolution: { ...plan.resolution, check: { ...plan.resolution.check, statistic } } };
        }
        const live = await Promise.all(bindings.map(([uuid]) => fromUuid(uuid)));
        if (live.some((t,i) => !t?.actor || t.actor.uuid !== bindings[i][1])) return ui.notifications.warn("One of the creatures changed.");
        sourceToken = live[0];
        chosenTargets = live.slice(1);
        const problem = check();
        if (problem) return ui.notifications.warn(problem);
        if (plan.sharedAction === "stars") {
            const other = chosenTargets[0].actor;
            const ally = other.uuid === item.actor.uuid || (item.actor.isAllyOf?.(other) ?? (item.actor.alliance && item.actor.alliance === other.alliance));
            if (!ally && !enemyOf(sourceToken,chosenTargets[0])) return ui.notifications.warn("Choose an ally or enemy.");
        }
        return postCard({ plan, item, sourceActor: item.actor, sourceToken, tokens: chosenTargets });
    }
    if (plan?.hitAction) {
        if (!isActiveGM()) return;
        plan = await prepareHit(item, plan, sourceToken, chosenTargets);
        if (!plan) return;
    }
    if (plan?.damageStrike || plan?.brutalDisarm || plan?.painfulWound || plan?.snagPenalty) {
        if (!isActiveGM()) return;
        const target = chosenTargets[0];
        if (plan.damageStrike === "fracture" && (!target || target.actor?.isOfType?.("creature") === false))
            return noteToGM(item.actor, sourceToken, plan.notes);
        const weapon = plan.damageStrike && !plan.strikeRanged ? item.actor.items?.find?.(i => i.type === "melee" && strikeMatches(plan, i)) : null;
        const within = weapon || plan.brutalDisarm ? hitReach(item.actor, weapon) : null;
        const checkTarget = () => recipientRefusal({ recipient: { count: 1, within } }, item.name, sourceToken, chosenTargets);
        const issue = checkTarget();
        if (issue || !sourceToken || !target?.actor) return ui.notifications.warn(issue || "Choose the acting token and its target.");
        const victim = target.actor.uuid;
        if (plan.damageStrike === "harvest") {
            if (!harvestEligible(target.actor)) return ui.notifications.warn("Choose an animal or humanoid.");
            if (toggleOn(item.actor, "all", "harvest-flesh")) return ui.notifications.warn("Turn off Harvest Flesh on the sheet to avoid duplicate damage.");
        }
        if (plan.damageStrike === "bomb" && !await gmConfirms(item.name, "Does the chemist have a bomb?")) return;
        if (plan.brutalDisarm) {
            plan = await disarmWeapon(plan);
            if (!plan) return;
        }
        // Sheet uses without a captured reaction event need the GM's trigger check.
        if (plan.painfulWound && !await gmConfirms(item.name, "Did this creature take damage from its melee Strike?")) return;
        if (plan.snagPenalty) {
            if (!await gmConfirms(item.name, "Did this creature trigger the reaction while adjacent?")) return;
            plan = await snagCheck(plan);
        }
        if (checkTarget() || target.actor?.uuid !== victim || sourceToken.actor?.uuid !== item.actor.uuid)
            return ui.notifications.warn("The source or target changed. Choose them again.");
        if (!plan.damageStrike) return postCard({ plan, item, sourceActor: item.actor, sourceToken, tokens: chosenTargets });
    }
    if (plan?.objectAction) return isActiveGM() ? playObject({
        item, plan, source: sourceToken, targets: chosenTargets, refusal: recipientRefusal, post: postCard
    }) : null;
    if (plan?.curse) return isActiveGM() ? playCurse({
        item, plan, source: sourceToken, targets: chosenTargets, refusal: recipientRefusal,
        encounter: encounterOf, uses: usesThisRound, post: postCard
    }) : null;
    if (plan?.exposure && !isActiveGM()) return;
    if (["splash", "focus"].includes(plan?.exposure)) return playExposure({
        item, plan, source: sourceToken, targets: chosenTargets, confirm: confirmPrinted, refusal: recipientRefusal,
        encounter: encounterOf, post: postCard, uses: usesThisRound
    });
    if (plan?.exposure === "plague" && (item.actor?.system?.attributes?.hp?.value !== 0 || sourceToken?.actor?.uuid !== item.actor.uuid))
        return ui.notifications.warn("Cloud of Plague requires the source token at 0 HP.");
    if (plan?.builtin === "capsize") return isActiveGM() ? playCapsize(item, plan, sourceToken, chosenTargets, sameLevel) : null;
    // (Recheck 13: in an encounter or not — the way-picker too — its creature checked first. Recheck 16: any plan that holds to one creature in
    // reach.)
    if (plan?.recipient && (plan.builtin === "modes" || plan.resolution)) {
        const refused = recipientRefusal(plan, item.name, sourceToken, chosenTargets);
        if (refused) { ui.notifications?.warn?.(refused); return; }
    }
    // (Follow-up audit C2: a requirement the module can't see — Remove Face's "Impersonating a creature with a face", Whispering Scythe's "holding
    // his scythe" — the GM says yes on its words first; no, and nothing is posted.)
    const quarry = plan?.shadow ? chosenTargets[0]?.actor?.uuid : null;
    if (plan?.gateRequires && plan.requires && !(await confirmPrinted(item, sourceToken, plan))) return;
    if (plan?.shadow) {
        if (toggleOn(item.actor, "all", "mimic-shadow")) return ui.notifications.warn("Turn off the sheet's Mimic Shadow switch first. It also affects bystanders.");
        const target = chosenTargets[0];
        const current = await fromUuid(uuidOf(target)).catch(() => null);
        if (!quarry || current?.actor?.uuid !== quarry) return ui.notifications.warn("The target changed. Choose its shadow again.");
        if (quarry === item.actor.uuid) return ui.notifications.warn("Choose another creature's shadow.");
        return startShadow(item.actor, shadowUse => postCard({ plan: { ...plan, shadowUse }, item, sourceActor: item.actor, sourceToken, tokens: [current] }));
    }
    // (2026-10-27: a card turned back, plan.reflect — reflectCard, at the user's own targets.)
    if (plan?.reflect) {
        await reflectCard({ plan, item, userToken: sourceToken, targets: [...(chosenTargets ?? [])] });
        return;
    }
    // An area that lasts (batch 256): its Region and card (scripts/zones.js).
    if (plan?.builtin === "zone") {
        await startZone({ item, plan, sourceToken });
        const recharge = rechargeFormula(item, plan);
        if (recharge) await noteToGM(item.actor, sourceToken, [rechargeWarning(item.actor, item.name), await startRecharge({ actor: item.actor, item, formula: recharge, tokenUuid: sourceToken?.document?.uuid ?? sourceToken?.uuid ?? null })].filter(Boolean));
        return;
    }
    // (Batch 295: creatures it makes or becomes — Eye Probe's probes, the Gestalt: their tokens and card, scripts/conjure.js.)
    if (plan?.builtin === "conjure") {
        await startConjure({ item, plan, sourceToken });
        return;
    }
    // (Batch 299: a trap's own Strike, offered at the creatures it hits; scripts/reactions.js.)
    if (plan?.builtin === "trap-strike") {
        await trapStrikes({ item, plan, sourceToken });
        return;
    }
    // (Batch 274: a choice PF2e holds as the ability's own toggle — Ablative Adaptation's material: the toggle set to it.)
    if (plan?.builtin === "roll-option") {
        // (Batch 276: a plain toggle switched on or off — Extend Strands. Its domain, the rule's own: "skill-check" there.)
        // (Batch 292, Sphere Shift: the toggle on another of its items, by name — its Elemental Attunement's.)
        const holder = plan.itemName ? item.actor?.items?.find?.((entry) => entry.name === plan.itemName) ?? item : item;
        const rule = (holder.system?.rules ?? []).find((entry) => entry?.key === "RollOption" && entry.option === plan.option);
        await item.actor?.toggleRollOption?.(plan.domain ?? rule?.domain ?? "all", plan.option, holder.id, plan.value ?? true, plan.suboption ?? null);
        await noteToGM(item.actor, sourceToken, [`<strong>${item.name}</strong>: ${plan.label ?? plan.suboption}.`, ...(plan.notes ?? [])]);
        return;
    }
    // (Batch 274: a table rolled — Unstable Feedback's Wellspring Surge for the caster: PF2e's table drawn to chat, for the GM to apply.)
    if (plan?.builtin === "roll-table") {
        const table = plan.table?.uuid ? await fromUuid(plan.table.uuid).catch(() => null) : null;
        if (table?.draw) await table.draw();
        await noteToGM(item.actor, sourceToken, [`<strong>${item.name}</strong>: ${table ? `${plan.table.name} rolled` : `roll ${plan.table?.name ?? "its table"} by hand`}, on ${plan.target ?? "its target"}.`, ...(plan.notes ?? [])]);
        return;
    }
    const formula = rechargeFormula(item, plan);
    // Used again while it recharges: the card says so (the GM decides).
    const warning = formula ? rechargeWarning(item.actor, item.name) : null;
    if (plan?.resolution && plan.trigger?.nextHit) {
        const combat = game.combat?.started ? game.combat : null;
        pendingNextHit.set(item.actor.uuid, { plan, item, at: Date.now(), actorId: item.actor.id, tokenId: (sourceToken?.document ?? sourceToken)?.id ?? null, combat: combat ? { id: combat.id, round: combat.round, turn: combat.turn } : null });
        const escape = (value) => String(value ?? "").replace(/[&<>"']/g, "");
        await noteToGM(item.actor, sourceToken, [`<strong>${escape(item.name)}</strong>: until the start of its next turn, the first creature its ${escape(plan.trigger.nextHit.strike)} Strike hits rolls the save.${plan.requires ? ` Only if: ${escape(plan.requires)}.` : ""}`]);
        return;
    }
    // A follow-up to a Strike (batch 36, "last action was a successful jaws Strike"): on the creature that Strike hit.
    if (plan?.resolution && plan.trigger?.followUp && (plan.trigger.event ?? "use") === "use") {
        await followUpCard(item, plan, sourceToken, warning, targets);
        return;
    }
    // (Recheck 63, Perverse Prayer: a reaction whose other trigger the module can't see — a Sustain — played from the sheet at the GM's targets.)
    if (plan?.resolution && ((plan.trigger?.event ?? "use") === "use" || plan.trigger?.sustain) && cardCheck(plan)) {
        // On itself (Go Dark, batch 26): its own token; on its allies around it: those in its emanation; otherwise the GM's targets.
        const area = plan.targeting?.allies && plan.targeting.area?.type === "emanation" ? Number(plan.targeting.area.value) || 0 : 0;
        // (Stoke the Flames, batch 52: its foes within its distance taking persistent damage of that type.)
        const taking = plan.targeting?.taking && sourceToken ? Number(plan.targeting.area?.value) || 0 : 0;
        // (Recheck 7, Luminous Pattern: "all creatures within" its emanation — everyone around it, hidden ones included (their card the GMs').)
        // (Recheck 7, Medic!: exactly one adjacent creature, refused before anything's rolled.)
        if (plan.targeting?.adjacent && !(chosenTargets.length === 1 && sourceToken && adjacentTo(sourceToken, chosenTargets[0]))) {
            ui.notifications?.warn?.(`${item.name}: target exactly one creature adjacent to ${sourceToken?.name ?? item.actor.name}${sourceToken ? "" : " (its token on the scene)"}.`);
            return;
        }
        // (Position family: on the creature it holds — exactly one target, Grabbed or Restrained now; a requirement it can't see, the GM confirms.)
        // (Recheck 37: held by this creature — another known holder or another Level refused; a hold of unknown source the GM confirms on the
        // requirement's words.)
        if (plan.targeting?.held) {
            const holder = sourceToken?.document ?? sourceToken;
            const hold = chosenTargets.length === 1 && holder ? holdState(holder, chosenTargets[0]) : "no";
            if (hold === "other") { ui.notifications?.warn?.(`${item.name}: ${chosenTargets[0].name} is held by another creature.`); return; }
            if (hold === "no") { ui.notifications?.warn?.(`${item.name}: target the one creature ${sourceToken?.name ?? item.actor.name} has Grabbed (Grabbed or Restrained, on its Level).`); return; }
            // (Recheck 38/39: the card bound to that hold — its Grabbed or Restrained and this holder's grab Effect, taken before any question and
            // checked after, so a new one made meanwhile isn't taken for it.)
            const binding = holdBinding(chosenTargets[0], hold, holder.actor?.uuid);
            if (hold === "unknown" && !(await confirmHold(item, sourceToken, chosenTargets[0], plan))) return;
            if (plan.confirmRequires && !(await confirmPrinted(item, sourceToken, plan))) return;
            if (!heldStill(holder, chosenTargets[0], binding)) { ui.notifications?.warn?.(`${item.name}: ${chosenTargets[0].name}'s hold changed — use it again.`); return; }
            plan = { ...plan, heldBinding: binding };
        }
        // (Recheck 37: a move through creatures up to a size — a known bigger one refused; its Strike against each first where it says so.)
        if (plan.targeting?.trample?.size) {
            // (Position family part 2, Rollout Trample: a state it must be in, the GM confirms on the printed words.)
            if (plan.confirmRequires && !(await confirmPrinted(item, sourceToken, plan))) return;
            const big = chosenTargets.filter((token) => !fitsSize(token.actor?.system?.traits?.size?.value, plan.targeting.trample.size));
            if (big.length) { ui.notifications?.warn?.(`${item.name}: only ${plan.targeting.trample.size} or smaller creatures — not ${big.map((token) => token.name).join(", ")}.`); return; }
        }
        // (Recheck 38: the creatures the GM confirmed, and those only — fixed on the card.)
        if (plan.confirmHit) {
            if (!chosenTargets.length) { ui.notifications?.warn?.(`${item.name}: target the creatures its Strike hit first.`); return; }
            if (!(await confirmWords(item, sourceToken, `${plan.confirmHit} Targets: ${chosenTargets.map((token) => token.name).join(", ")}.`, "Were these the creatures it hit?"))) return;
            plan = { ...plan, lockTargets: true };
        }
        // (Recheck 44, Transpose: one or two creatures within its distance on its Level, a pair the same size; itself only as one of a pair, and
        // then no save for it — the other creature's card. Fixed once checked.)
        if (plan.targetLimits) {
            const rule = plan.targetLimits;
            const from = sourceToken?.document ?? sourceToken;
            const grid = from?.parent ? gridOf(from.parent) : null;
            const isSource = (token) => from && ((token.document ?? token).uuid ?? token.id) === (from.uuid ?? from.id);
            const refuse = (why) => { ui.notifications?.warn?.(`${item.name}: ${why}`); return true; };
            const sizeOf = (token) => token.actor?.system?.traits?.size?.value ?? null;
            if (!grid) { refuse("its token must be on the scene."); return; }
            if (chosenTargets.length < (rule.min ?? 1) || chosenTargets.length > rule.max) { refuse(`target ${rule.min ?? 1}${rule.max > (rule.min ?? 1) ? `–${rule.max}` : ""} creatures.`); return; }
            for (const token of chosenTargets) {
                const to = token.document ?? token;
                if (isSource(token)) continue;
                if ((to.parent && to.parent !== from.parent && to.parent.id !== from.parent?.id) || !sameLevel(from, to) || distanceFeet(box(from, grid.size), box(to, grid.size), grid) > rule.within) { refuse(`${token.name} isn't within ${rule.within} feet on its Level.`); return; }
            }
            if (rule.selfInPairOnly && chosenTargets.some(isSource) && chosenTargets.length !== 2) { refuse("it can be a target only as one of two."); return; }
            if (rule.pairSameSize && chosenTargets.length === 2 && sizeOf(chosenTargets[0]) !== sizeOf(chosenTargets[1])) { refuse("two targets must be the same size."); return; }
            // (Recheck 45: every target checked first; then a willing one, the GM says, doesn't save — off the card, counted as moving.)
            const self = chosenTargets.find(isSource);
            const willing = [];
            if (rule.askWilling) for (const token of chosenTargets.filter((entry) => !isSource(entry))) if (await confirmWords(item, sourceToken, `${token.name} is a target.`, "Is it willing (no save)?").catch(() => false)) willing.push(token);
            const named = [self, ...willing].filter(Boolean);
            chosenTargets = chosenTargets.filter((token) => !isSource(token) && !willing.includes(token));
            if (!chosenTargets.length) { await noteToGM(item.actor, sourceToken, [`<strong>${htmlEscape(item.name)}</strong>: ${htmlEscape(named.map((token) => token.name).join(" and "))} — no save; ${htmlEscape(plan.groupResult?.allFail ?? "it takes effect.")}`]); return; }
            // (Recheck 46: who doesn't save — the GMs', in their own note; the card names no one, a hidden willing creature least of all.)
            if (willing.length) await noteToGM(item.actor, sourceToken, [`<strong>${htmlEscape(item.name)}</strong>: willing, no save — ${htmlEscape(willing.map((token) => token.name).join(" and "))}; the pair is ${htmlEscape([...named, ...chosenTargets].map((token) => token.name).join(" and "))}.`]);
            plan = { ...plan, lockTargets: true, ...(named.length ? { notes: [...(plan.notes ?? []), self && !willing.length ? "It is the other of the pair (no save for it)." : "One of the pair doesn't save (the GM's note)."] } : {}) };
        }
        // (Recheck 44, Ravenous Winds: which creature each segment chose, and its range from that segment, the GM confirms; then fixed.)
        if (plan.confirmTargets) {
            if (!chosenTargets.length) { ui.notifications?.warn?.(`${item.name}: target its creatures first.`); return; }
            if (!(await confirmWords(item, sourceToken, `Targets: ${chosenTargets.map((token) => token.name).join(", ")}.`, plan.confirmTargets))) return;
            plan = { ...plan, lockTargets: true };
        }
        // (Recheck 44, Ripping Grab: one creature — the one its last Strike with that weapon hit, or one it has Grabbed; a hold of unknown source the
        // GM confirms. Rips it free of an Immobilized it has only when the GM says that's from the named effect. Fixed.)
        if (plan.hitOrHeld) {
            const holder = sourceToken?.document ?? sourceToken;
            const target = chosenTargets.length === 1 ? chosenTargets[0] : null;
            if (!target || !holder) { ui.notifications?.warn?.(`${item.name}: target exactly one creature — the one its ${plan.hitOrHeld.strike} Strike just hit, or one it has Grabbed with ${item.name}.`); return; }
            const fresh = priorStrike && Date.now() - priorStrike.at <= ACTIVITY_WAIT ? priorStrike : null;
            const sameToken = (a, b) => ((a?.document ?? a)?.uuid ?? a?.id) === ((b?.document ?? b)?.uuid ?? b?.id);
            const hit = Boolean(fresh && sameToken(fresh.targetToken ?? fresh.target, target) && followUpFits({ strike: plan.hitOrHeld.strike, melee: false, on: ["success", "criticalSuccess"] }, { outcome: fresh.context.outcome, strikeName: fresh.strike.name, ranged: !!fresh.strike.isRanged, attackEffects: fresh.strike.system?.attackEffects?.value ?? [] }));
            // (Recheck 45: held, by this ability's own grab — another of its grabs isn't it; bound before any question and checked after, and at Apply.)
            const ability = { uuid: item.uuid ?? null, name: item.name };
            const conflict = (target.actor?.itemTypes?.effect ?? []).some((effect) => ["grabbed", "restrained"].includes(effect.flags?.[MODULE_ID]?.timedCondition?.slug) && effect.flags[MODULE_ID].timedCondition.sourceActorUuid === holder.actor?.uuid && grabConflict(effect, ability));
            if (conflict) { ui.notifications?.warn?.(`${item.name}: ${target.name} has a "${item.name}" grab Effect from another ability's key — the GM sorts it out first.`); return; }
            const hold = hit ? null : holdState(holder, target);
            const binding = hold === "known" || hold === "unknown" ? holdBinding(target, hold, holder.actor?.uuid, ability) : null;
            const own = hold === "unknown" || (hold === "known" && binding.effects.length > 0);
            if (!hit && !own) { ui.notifications?.warn?.(`${item.name}: ${target.name} wasn't just hit by its ${plan.hitOrHeld.strike} Strike and isn't Grabbed by its ${item.name}.`); return; }
            if (hold === "unknown" && !(await confirmHold(item, sourceToken, target, plan))) return;
            const immobilized = (target.actor?.itemTypes?.condition ?? []).some((entry) => entry.slug === "immobilized" && entry.active !== false);
            const pinned = immobilized && plan.pinned && (await confirmWords(item, sourceToken, `${target.name} is Immobilized.`, `Is that from ${plan.pinned.effect}? (Yes: ripped free, ${plan.pinned.damage} damage.)`));
            if (binding && !heldStill(holder, target, binding)) { ui.notifications?.warn?.(`${item.name}: ${target.name}'s hold changed — use it again.`); return; }
            plan = { ...(pinned ? plan.pinned.plan : plan), lockTargets: true, ...(binding ? { heldBinding: binding } : {}) };
        }
        // (Saves audit, Ball Lightning Breath: one damage roll; the primary's card, then the arcs' to its nearest creatures at their own DC.)
        if (plan.chain) { await chainCards(item, plan, sourceToken, chosenTargets, warning); return; }
        // (Recheck 88: an area of its own — "each creature in its space", around it — needs its token; with none on the scene, refused, not the GM's
        // selection.)
        // (Recheck 89: and with a token not on a scene — whatever gives no area, never the GM's selection.)
        const fixed = sourceToken ? areaRecipients(plan, sourceToken) : null;
        if (ownArea(plan) && !fixed) { ui.notifications?.warn?.(`${item.name}: its area is around its token — use it from the token on the scene.`); return; }
        const tokens = plan.targeting?.target === "self" ? (sourceToken ? [sourceToken.object ?? sourceToken] : [])
            : fixed ? fixed
            : area && sourceToken ? tokensAround(sourceToken, area).filter((token) => (token.document ?? token).disposition === (sourceToken.document ?? sourceToken).disposition)
            // (Snuff: every creature, allies too, unless it says foes.)
            : taking ? tokensAround(sourceToken, taking).filter((token) => (!plan.targeting.foes || (token.document ?? token).disposition !== (sourceToken.document ?? sourceToken).disposition) && (token.actor?.itemTypes?.condition ?? []).some((condition) => condition.slug === "persistent-damage" && condition.system?.persistent?.damageType === plan.targeting.taking))
            : [...chosenTargets];
        // (Batch 119: its notes for the GM on the card — Double Breath's second area, a lingering gas.)
        const posted = await postCard({ plan, item, sourceActor: item.actor, sourceToken, tokens, warning: [warning, ...(plan.notes ?? [])].filter(Boolean).join(" ") || null });
        if (budget && posted && sourceToken) await markUsed(item.actor, sourceToken.document ?? sourceToken, item.name, budget);
        return;
    }
    // A PF2e effect on itself, its allies or a target (Battle Cry, Fiery Rhetoric): the card applies it. Not its own
    // self effect, which PF2e's card already applies.
    if (plan?.resolution?.kind === "effect" && (plan.trigger?.event ?? "use") === "use" && !plan.resolution.applications.every((application) => application.selfEffect)) {
        const state = createEffectCard({
            plan,
            ability: { name: item.name, uuid: item.uuid },
            source: { actorUuid: item.actor.uuid, tokenUuid: sourceToken?.document?.uuid ?? sourceToken?.uuid ?? null, name: sourceToken?.name ?? item.actor.name },
            targets: [...chosenTargets].map((token) => effectTarget(token, sourceToken)),
            // (Its notes on the card too: a feat's "Stride once first"; 2026-10-30, the feat module's Foundry test.)
            warning: [warning, ...(plan.notes ?? [])].filter(Boolean).join(" ") || null
        });
        if (state) await ChatMessage.create({ content: cardHTML(state), speaker: ChatMessage.getSpeaker({ actor: item.actor, token: sourceToken ?? undefined }), flags: { [MODULE_ID]: { [FLAG]: state } } });
        return;
    }
    // Used in one of several ways (two breath weapons): the GM picks the way on the card.
    // (Batch 179: or one that casts a spell, Hilarious Exhalation's Laughing Gas.)
    // (Batch 273: or ways that are builtins — a stance or a self-effect of its choice, a maneuver against everyone around it.)
    // (Saves audit, Heat Beam: "The second and third time … in the same round, the DC lowers" — counted per creature and round in an encounter,
    // the way picked for the GM; outside one, the GM picks.)
    // (Recheck 12: its one living creature in reach first, before a use is counted; the uses read from the cards in chat — each card posted this
    // round of this encounter for this creature's ability — so a card that failed to post isn't counted, and a reload or another GM counts the
    // same; one at a time per ability on this client.)
    if (plan?.builtin === "modes" && plan.byUse && game.combat?.started) {
        const combat = game.combat;
        const key = `${item.actor.uuid}|${item.id ?? item.name}`;
        return serially(`uses:${key}`, async () => {
            const used = usesThisRound(key, combat);
            const way = plan.modes[Math.min(used, plan.modes.length - 1)];
            if (!way?.plan) return;
            return playAbility(item, { ...way.plan, useCount: { key, combatId: combat.id, round: combat.round } }, sourceToken, chosenTargets);
        });
    }
    if (modesWithCards(plan)) {
        // (Recheck C1, Eye Ray: its options only on the hit of the Strike just before — that creature, that degree — one picker for each hit.)
        let hit = null;
        if (plan.afterHit) {
            const bound = await boundHit(item, plan, sourceToken, priorStrike);
            if (!bound) return;
            chosenTargets = [bound.token];
            hit = bound.hit;
        }
        await postModeCard({ plan, item, sourceToken, tokens: [...chosenTargets], warning, hit });
        return;
    }
    // It heals itself (Abyssal Healing, Vine Splint; batch 24): PF2e's own healing roll, with its buttons to apply it; its
    // requirements and its other words in the roll's heading, for the GM.
    if (plan?.resolution?.kind === "healing" && plan.targeting?.target === "self") {
        await healSelf(item, plan, sourceToken, warning);
        return;
    }
    // More damage on its own Strikes for a while (batch 37, Vocal Warm-Up): an effect on the monster with that damage, for its time;
    // not when the ability links PF2e's own effect (its card offers that).
    // (Batch 39: a bonus to its AC for a while, Dueling Parry; a plan with its own time only, not a rage's, whose PF2e effect is linked.)
    // (Batch 235: with no time of its own, its model's rounds — Raise Shields, Blood Fury, a rage with no PF2e effect; its healing too.)
    // (Recheck 33, Stone Throes: Petrified on itself as it's used, marked as this ability's; used again where it ends that way, the marked one
    // goes. A Petrified it didn't make is never touched.)
    if (plan?.builtin === "self-petrify") { await selfPetrifyNow(item, plan, sourceToken); return; }
    if (plan?.builtin === "self-effect" && (plan.duration || plan.model) && (plan.damage?.length || plan.model?.modifiers?.length || plan.model?.resistances?.length || plan.model?.tempHp || plan.model?.regeneration || plan.model?.materials?.length || plan.model?.toggle || plan.model?.hitBack || plan.model?.fastHealing) && !/@UUID\[Compendium\.[\w-]+\.[\w-]*effects?\.Item\./i.test(item.system?.description?.value ?? "")) {
        // (State family: a requirement, trigger, frequency or cost the module can't see — the GM confirms on the printed words first.)
        if (plan.nativeToggle && plan.confirmRequires && !(await confirmPrinted(item, sourceToken, plan))) return;
        const made = await strikeBuff(item, plan, sourceToken);
        // (Recheck 31: said on only when the effect was made.)
        // (Recheck 30: what PF2e's switch doesn't do — a Speed penalty, no spells, a Frightened rule — the GM's, from the printed words, whispered.)
        if (plan.nativeToggle && made === true) await Promise.resolve(ChatMessage.create({ content: `<p><strong>${htmlEscape(item.name)}</strong> is on: PF2e's own switch, in an effect on it. Anything else printed is yours — as printed:</p><p>${htmlEscape(plan.gmText ?? "")}</p>`, speaker: { alias: "GM" }, whisper: (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id) })).catch(() => null);
        if (Number(plan.heal) > 0) {
            const actor = sourceToken?.actor ?? item.actor;
            const hp = actor.system?.attributes?.hp;
            if (hp) await actor.update({ "system.attributes.hp.value": Math.min(Number(hp.max) || Infinity, Number(hp.value) + Number(plan.heal)) });
            await noteToGM(item.actor, sourceToken, [`<strong>${item.name}</strong>: it regains ${Number(plan.heal)} Hit Points.`]);
        }
        if (formula) await noteToGM(item.actor, sourceToken, [warning, await startRecharge({ actor: item.actor, item, formula, tokenUuid: sourceToken?.document?.uuid ?? sourceToken?.uuid ?? null })].filter(Boolean));
        return;
    }
    // Batch 41 (the user's choices, 2026-10-11): Mythic abilities and Quickened Casting as notes for the GM; Poison Weapon's poison
    // with its next weapon Strike that hits.
    if (plan?.builtin === "mythic" && plan.kind !== "undying") {
        await noteToGM(item.actor, sourceToken, [`<strong>${item.name}</strong>: it spends 1 Mythic Point and ${plan.kind === "remove-condition" ? "ends one condition affecting it (remove it from its sheet)" : "regains an expended spell, or another use of what it names"}.`]);
        return;
    }
    if (plan?.builtin === "quickened-casting") {
        await noteToGM(item.actor, sourceToken, [`<strong>${item.name}</strong>: its next spell${plan.maxRank ? ` (rank ${plan.maxRank} or lower)` : ""} takes one action fewer (minimum 1).`]);
        return;
    }
    if (plan?.builtin === "poison-weapon") {
        pendingPoisons.set(item.actor.uuid, { name: plan.poison.name, plan: plan.poison.plan, item, at: Date.now() });
        await noteToGM(item.actor, sourceToken, [`<strong>${item.name}</strong>: ${plan.poison.name} on its weapon. Its card comes with the next weapon Strike that hits (apply it if the Strike deals damage; a critical miss wastes it).${plan.own ? "" : " Take a dose from its inventory."}`]);
        return;
    }
    // (Batch 183, Word of Advice: its effect on the ally the GM targets — PF2e's extra damage on that ally's Strike — and a note that the ally can Stride
    // once and Strike once.)
    if (plan?.builtin === "ally-advance") {
        const scene = sourceToken?.parent ?? canvas.scene;
        const grid = gridOf(scene);
        const allies = sourceToken ? [...chosenTargets].map((token) => token.document ?? token).filter((token) => token.id !== sourceToken.id && token.actor && token.disposition === sourceToken.disposition && distanceFeet(box(sourceToken, grid.size), box(token, grid.size), grid) <= plan.within) : [];
        const effect = plan.uuid ? await fromUuid(plan.uuid).catch(() => null) : null;
        if (effect) for (const token of allies) await token.actor.createEmbeddedDocuments("Item", [{ ...effect.toObject(), flags: { ...(effect.toObject().flags ?? {}), [MODULE_ID]: { allyAdvance: { sourceActorUuid: item.actor.uuid } } } }]);
        const extra = (plan.extraDamage ?? []).map((formula) => formula.replace(/\[(\w+)\]/, " $1")).join(" + ");
        // (Batch 202, Kingpin's Command: with the ally's reaction, each ally once; no extra damage.)
        // (Batch 215: a Strike only, as its reaction; only an ally of a trait, of a lower level; its notes.)
        const how = plan.reaction ? (plan.noStride ? "can Strike as its reaction" : "can Stride and Strike as its reaction") : "can Stride once and Strike once, in any order";
        const once = `${plan.oncePerAlly ? " Each ally only once a day." : ""}${plan.trait ? ` Only ${/^[aeiou]/i.test(plan.trait) ? "an" : "a"} ${plan.trait} ally${plan.lowerLevel ? " of a lower level, beside the target" : ""}.` : ""}${plan.notes?.length ? ` ${plan.notes.join(" ")}` : ""}`;
        await noteToGM(item.actor, sourceToken, [`<strong>${item.name}</strong>: ${allies.length ? `${allies.map((token) => token.name).join(", ")} ${how}${extra ? `; ${effect ? "its effect adds" : "add"} ${extra} damage on a hit` : ""}.${once}` : `target an ally within ${plan.within} feet first: it ${how}${extra ? `, adding ${extra} damage on a hit` : ""}.${once}`}`]);
        return;
    }
    // (Batch 167, Tactical Direction: PF2e's own Attack of Opportunity granted to its allies of that trait in the emanation, until the end of their
    // next turn — an effect on each, its GrantItem the glossary's ability; PF2e times it a round from this turn, so the GM ends it early by hand.)
    if (plan?.builtin === "grant-aoo") {
        const scene = sourceToken?.parent ?? canvas.scene;
        const grid = gridOf(scene);
        const reactive = (actor) => actor.itemTypes.action.some((entry) => /^(?:attack of opportunity|reactive strike)$/i.test(entry.name) || ["attack-of-opportunity", "reactive-strike"].includes(entry.system?.slug));
        // (Batch 263, Set Defense: itself, until it moves or attacks.)
        const allies = plan.self && sourceToken ? [sourceToken.document ?? sourceToken] : sourceToken ? scene.tokens.filter((token) => token.id !== sourceToken.id && token.actor && token.disposition === sourceToken.disposition && (!plan.trait || (token.actor.system?.traits?.value ?? []).includes(plan.trait)) && distanceFeet(box(sourceToken, grid.size), box(token, grid.size), grid) <= plan.within) : [];
        const granted = [];
        for (const token of allies) {
            if (reactive(token.actor)) continue;
            await token.actor.createEmbeddedDocuments("Item", [{
                name: `${item.name}: ${plan.reaction ?? "Attack of Opportunity"}`,
                type: "effect",
                img: item.img ?? "icons/svg/sword.svg",
                flags: { [MODULE_ID]: { grantedAoo: { sourceActorUuid: item.actor.uuid } } },
                system: { description: { value: `<p>${plan.reaction ?? "Attack of Opportunity"} from <strong>${item.name}</strong> (${sourceToken.name}), ${plan.untilText ? plan.untilText : plan.until === "move-or-attack" ? "until it takes a move or attack action" : `until the end of ${plan.until === "source" ? `${sourceToken.name}'s` : "its"} next turn`}.</p>` }, duration: plan.until === "move-or-attack" || plan.untilText ? { value: -1, unit: "unlimited", expiry: null, sustained: false } : { value: 1, unit: "rounds", expiry: "turn-end", sustained: false }, tokenIcon: { show: true }, rules: [{ key: "GrantItem", uuid: plan.uuid ?? "Compendium.pf2e.bestiary-ability-glossary-srd.Item.hFtNbo1LKYCoDy2O", onDeleteActions: { granter: "cascade", grantee: "cascade" } }] }
            }]);
            granted.push(token.name);
        }
        // (Batch 176, Call to Arms: Reactive Strike until the end of its own next turn — the effect's own round; an ally that uses it immune after.)
        const reaction = plan.reaction ?? "Attack of Opportunity";
        // (Batch 265, Coil: until it Strikes with its fangs — its own words; its sheet's own Reactive Strike already there (Coiled Strike), said so.)
        const until = plan.untilText ? `${plan.untilText} (remove the effect then).` : plan.until === "move-or-attack" ? "until it takes a move or attack action (remove the effect then)." : plan.until === "source" ? `until the end of ${sourceToken.name}'s next turn.` : `until the end of ${granted.length === 1 ? "its" : "their"} next turn (the effect lasts a round: remove it sooner if that turn ends first).`;
        await noteToGM(item.actor, sourceToken, [`<strong>${item.name}</strong>: ${granted.length ? `${granted.join(", ")} gain${granted.length === 1 ? "s" : ""} ${reaction} ${until}` : plan.self ? `it already has ${reaction} on its sheet: it can use it ${plan.untilText ?? "while this lasts"}.` : `no ${plan.trait ?? ""} ally within ${plan.within} feet lacks ${reaction}.`.replace(/ {2,}/g, " ")}`, ...(plan.usedOnce ? [`One that uses this ${reaction} is immune to ${item.name} from ${sourceToken.name} for 10 minutes.`] : [])]);
        return;
    }
    // Hunt Prey (batch 39): its prey (the GM's target) and its edge, for the GM; PF2e can't count "the first hit each round".
    if (plan?.builtin === "hunt-prey") {
        const prey = [...chosenTargets][0];
        // (Batch 153, Lawbringer: every Strike against the creature it marks; batch 164, Mark for Death: deadly on its Strikes against it.)
        // (Batch 275, Punish the Naughty: a mark with no extra damage, its benefits its notes.)
        const marked = plan.every || plan.mark || plan.edge === "deadly";
        // (Batch 277, Krampus: PF2e's own toggle for the mark, its Perception and Survival bonuses behind it — switched on.)
        if (plan.toggle) await item.actor?.toggleRollOption?.((item.system?.rules ?? []).find((entry) => entry?.key === "RollOption" && entry.option === plan.toggle)?.domain ?? "all", plan.toggle, item.id, true);
        // (Batch 281, Challenge Foe: PF2e's rules wait on its mark — an Effect on itself with that slug, marking the creature.)
        if (plan.markSlug && prey) await item.actor.createEmbeddedDocuments("Item", [{ name: item.name, type: "effect", img: item.img, system: { slug: plan.markSlug, duration: { value: -1, unit: "unlimited", expiry: null, sustained: false }, rules: [{ key: "TokenMark", slug: plan.markSlug, uuid: prey.document?.uuid ?? prey.uuid }], description: { value: `<p>${prey.name}: its ${item.name}.</p>` } } }]);
        const edgeText = !plan.edge ? "" : plan.edge === "deadly" ? `Its ${plan.strike ?? ""} Strikes against that creature gain deadly d${plan.die}.`.replace(/ {2,}/g, " ") : plan.every ? `Each of its Strikes against that creature deals ${plan.dice}d${plan.die} more precision damage (add it to each hit).` : `The first time it hits its prey each round, it deals ${plan.dice}d${plan.die} more precision damage (add it to that hit).`;
        await noteToGM(item.actor, sourceToken, [`<strong>${item.name}</strong>: ${prey ? `${prey.name} is its ${marked ? "mark" : "prey"}` : `its ${marked ? "mark" : "prey"} is the creature it named`}. ${edgeText}`, ...(plan.notes ?? [])]);
        return;
    }
    // Knocking Sweep (batch 45): the basic action's card at each creature the GM targets (separate checks, each at the multiple attack
    // penalty it started with); a note when none is targeted.
    if (plan?.builtin === "skill-sweep") {
        const basic = basics()?.[plan.action];
        const tokens = [...chosenTargets];
        const penalty = plan.sameMap ? ", each at the multiple attack penalty it started with" : "";
        if (basic?.resolution && tokens.length) await postCard({ plan: basic, item, sourceActor: item.actor, sourceToken, tokens, warning: `Separate checks${penalty}.` });
        else await noteToGM(item.actor, sourceToken, [`<strong>${item.name}</strong>: it attempts to ${plan.action.replace(/^\w/, (letter) => letter.toUpperCase())} each creature within its reach (separate checks${penalty}). Target them before using it for their card.`]);
        return;
    }
    // Twin Feint (batch 43): its Strikes from the sheet; the second against an off-guard target, for the GM to give.
    // (Batch 80: what both hits bring — "If they both hit, the target becomes Slowed 1 for 1 round" — for the GM to apply.)
    // (Batch 213, Frightening Flurry: the value as many as the Strikes that hit.)
    if (plan?.builtin === "multi-strike" && plan.bothHit?.perHit) await noteToGM(item.actor, sourceToken, [`<strong>${item.name}</strong>: the target becomes ${plan.bothHit.conditions.map((entry) => entry.slug.replace(/^\w/, (letter) => letter.toUpperCase())).join(" and ")} with a value equal to the number of its Strikes that hit it.`]);
    else if (plan?.builtin === "multi-strike" && plan.bothHit) await noteToGM(item.actor, sourceToken, [`<strong>${item.name}</strong>: if ${plan.bothHit.atLeast ? `${plan.bothHit.atLeast} or more of its Strikes` : "both Strikes"} hit the same creature, ${bothHitText(plan.bothHit)}.`]);
    // (Batch 213, Hundred-Handed Whirlwind: damage even on a failed attack.)
    if (plan?.builtin === "multi-strike" && plan.missDamage?.length) await noteToGM(item.actor, sourceToken, [`<strong>${item.name}</strong>: a creature it fails to hit (not a critical failure) still takes ${plan.missDamage.map((formula) => formula.replace(/\[(\w+)\]/, " $1")).join(" + ")} damage.`]);
    // (Batch 89, Claw Rake: both Strikes at its highest attack bonus.)
    if (plan?.builtin === "multi-strike" && plan.noMap) await noteToGM(item.actor, sourceToken, [`<strong>${item.name}</strong>: each Strike at its highest attack bonus (no multiple attack penalty).`]);
    // (Batch 83, Eviscerate: each Strike's own penalty.)
    if (plan?.builtin === "multi-strike" && plan.penalties?.some(Boolean)) await noteToGM(item.actor, sourceToken, [`<strong>${item.name}</strong>: ${plan.penalties.map((value, index) => `Strike ${index + 1} ${value ? `at −${value}` : "at its full bonus"}`).join(", ")}${plan.requires === "first-attack" ? "; only before any other attack this turn" : ""}.`]);
    // (Batch 82, Pike and Strike: the second Strike only after a hit, at the same penalty; or instead the move, the GM's choice.)
    if (plan?.builtin === "multi-strike" && plan.ifFirstHits) await noteToGM(item.actor, sourceToken, [`<strong>${item.name}</strong>: only if the ${plan.strikes?.[0] ?? "first"} Strike hits, the ${plan.strikes?.[1] ?? "second"} Strike at the same multiple attack penalty${plan.instead ? `, or instead ${plan.instead}` : ""}.`]);
    // (Batch 102, Flurry of Pods: not at the creatures it holds.)
    if (plan?.builtin === "multi-strike" && plan.notGrabbed) await noteToGM(item.actor, sourceToken, [`<strong>${item.name}</strong>: a Strike at each creature in its reach except those it already has Grabbed, at the same multiple attack penalty.`]);
    // (Batch 242, Titanic Charge: a charge's other words for the GM.)
    if (plan?.builtin === "charge" && plan.notes?.length) await noteToGM(item.actor, sourceToken, [`<strong>${item.name}</strong>: ${plan.notes.join(" ")}`]);
    // (Batch 124: its other words for the GM, Twisting Reach's cover ignored.)
    if (plan?.builtin === "multi-strike" && plan.notes?.length) await noteToGM(item.actor, sourceToken, [`<strong>${item.name}</strong>: ${plan.notes.join(" ")}`]);
    // (Batch 152: Hellfire Flurry's extra damage on its Strikes until the end of its turn — its own switch when PF2e gives it one; Fan of
    // Daggers' critical hits, a card on each crit among its next Strikes; Haunting Assault's Demoralize after its Strikes, on the GM's target.)
    if (plan?.builtin === "multi-strike" && plan.extraDamage?.length) await strikeBuff(item, { builtin: "self-effect", actions: plan.actions, model: { name: item.name, rounds: 0, modifiers: [], tempHp: 0 }, damage: plan.extraDamage, strike: null, melee: false, duration: { value: 0, unit: "rounds", expiry: "turn-end" } }, sourceToken);
    if (plan?.builtin === "multi-strike" && plan.critical) {
        const critical = (plan.critical.conditions ?? []).map((entry) => ({ slug: entry.slug, value: entry.value ?? null, duration: entry.rounds ? { mode: "fixed", value: entry.rounds, unit: "rounds", expiry: "turn-start", anchor: "source-turn" } : null }));
        const strike = plan.strikes?.every((name) => name && name === plan.strikes[0]) ? plan.strikes[0] : null;
        await setPending(item.actor.uuid, { item, plan: { builtin: "strike-activity", strike, onHit: { conditions: [], critical, push: null, damage: [], criticalDamage: [...(plan.critical.damage ?? [])], save: null, size: null } }, token: sourceToken, at: Date.now(), left: plan.strikes?.length ?? 1, critOnly: true });
    }
    if (plan?.builtin === "multi-strike" && plan.then) {
        const basic = basics()?.[plan.then];
        const tokens = [...chosenTargets].slice(0, 1);
        if (basic?.resolution && tokens.length) await postCard({ plan: basic, item, sourceActor: item.actor, sourceToken, tokens, warning: "After its Strikes." });
        else await noteToGM(item.actor, sourceToken, [`<strong>${item.name}</strong>: after its Strikes, it attempts to ${plan.then.replace(/^\w/, (letter) => letter.toUpperCase())} that creature. Target it before using it for its card.`]);
    }
    // (Batch 156, Battering Blow: PF2e's Shove at the GM's target after the Strike, hit or miss.)
    if (plan?.builtin === "strike-activity" && plan.afterStrike) {
        const basic = basics()?.[plan.afterStrike];
        const tokens = [...chosenTargets].slice(0, 1);
        if (basic?.resolution && tokens.length) await postCard({ plan: basic, item, sourceActor: item.actor, sourceToken, tokens, warning: "After its Strike, hit or miss." });
    }
    if (plan?.builtin === "multi-strike" && plan.secondOffGuard) await noteToGM(item.actor, sourceToken, [`<strong>${item.name}</strong>: ${plan.secondOffGuard === "hit" ? "if the first Strike hits, " : ""}the target is off-guard against the second Strike (−2 AC for that roll).`]);
    // (Follow-up audit C4: what comes before its Strike — Sudden Throw's Perception check, Gut Shot's off-guard and its own 1d4 — each its card,
    // at the creature it Strikes (one, checked first) or on itself; one refused, nothing posted or armed.)
    // (Astra's C4 review: the creature it's used against first — one, within its distance — before anything's posted or armed; once per round
    // counted from the last card posted, so a use cut short isn't counted; a part that didn't post stops it, the rest said for the GM, and a
    // retry posts only what's missing.)
    if (plan?.builtin === "strike-activity" && plan.bindTarget && plan.recipient) {
        const refused = recipientRefusal(plan, item.name, sourceToken, [...chosenTargets]);
        if (refused) { ui.notifications?.warn?.(refused); return; }
    }
    if (plan?.dictum) {
        if (!isActiveGM() || !sourceToken) return;
        if (toggleOn(item.actor,"all","devourers-dictum")) return ui.notifications.warn("Turn off Devourer's Dictum on the sheet to avoid duplicate damage.");
        const target = chosenTargets[0];
        const beforePick = turnKey(sourceToken);
        plan = await chooseDictum(plan,sourceToken.document ?? sourceToken,target.document ?? target,recipientRefusal);
        if (!plan || !sameTurn(beforePick,sourceToken)) return;
    }
    if (plan?.nightmare) {
        const victim = chosenTargets[0]?.actor?.uuid;
        const rule = { recipient: { count:1, within:hitReach(item.actor) } };
        if (!sourceToken || !victim || recipientRefusal(rule,item.name,sourceToken,chosenTargets))
            return ui.notifications.warn("Choose one creature within melee reach.");
        if (item.actor.rollOptions?.all?.["nightmarish-attack"]) return ui.notifications.warn("Turn off Nightmarish Attack on the sheet first.");
        if (!await gmConfirms(item.name,"Has Etward used Dream Invasion on this target before?")) return;
        if (chosenTargets[0]?.actor?.uuid !== victim || recipientRefusal(rule,item.name,sourceToken,chosenTargets))
            return ui.notifications.warn("The target or range changed.");
    }
    if (plan?.howl) {
        const encounter = encounterOf(sourceToken);
        const victim = chosenTargets[0]?.actor?.uuid;
        if (!encounter) return ui.notifications.warn("Howling Bullet requires rolled initiative.");
        if (!await gmConfirms(item.name, "Has Palzu rolled initiative without acting yet in this combat?")) return;
        if (encounter !== encounterOf(sourceToken) || !victim || chosenTargets[0]?.actor?.uuid !== victim ||
            recipientRefusal(plan,item.name,sourceToken,chosenTargets)) return ui.notifications.warn("The encounter or target changed.");
    }
    if (plan?.builtin === "strike-activity" && plan.atUse?.length) {
        const own = sourceToken ? [sourceToken.object ?? sourceToken] : [];
        const at = (card) => (card.self ? own : [...chosenTargets]);
        for (const card of plan.atUse) {
            if (card.self && !own.length) { ui.notifications?.warn?.(`${item.name}: use it from its token on the scene.`); return; }
            const refused = card.recipient ? recipientRefusal(card, item.name, sourceToken, at(card)) : null;
            if (refused) { ui.notifications?.warn?.(refused); return; }
        }
        const useKey = `${item.actor.uuid}:before:${item.id ?? item.name}`;
        if (atUseBusy.has(useKey)) { ui.notifications?.warn?.(`${item.name}: its last use is still posting.`); return; }
        atUseBusy.add(useKey);
        try {
            const combat = encounterOf(sourceToken);
            const count = plan.oncePerRound && combat ? { key: useKey, combatId: combat.id, round: combat.round } : null;
            const usedNow = atUseUsed.get(useKey);
            if (count && (usesThisRound(useKey, { id: count.combatId, round: count.round }) || (usedNow?.combatId === count.combatId && usedNow?.round === count.round))) { ui.notifications?.warn?.(`${item.name} was already used this round.`); return; }
            const targetId = uuidOf(chosenTargets[0]);
            // (Astra's C4 recheck: each part tagged on its card — this use's key, target, round, index — and what's delivered read back from chat,
            // so a card that posted and then threw, or a reload, isn't posted again.)
            const attempt = foundry.utils?.randomID?.() ?? String(Math.random()).slice(2);
            const tagged = () => [...[...(game.messages?.values?.() ?? [])].map((each) => ({ id: each.id, tag: each.flags?.[MODULE_ID]?.card?.plan?.beforeUse })), ...atUseTags.map((tag) => ({ id: null, tag }))]
                .filter(({ tag }, position, all) => tag && all.findIndex(({ tag: other }) => other?.attempt === tag.attempt && other.index === tag.index) === position).sort((x, y) => x.tag.at - y.tag.at).filter(({ tag }) => tag?.key === useKey && tag.target === targetId && (count ? tag.combatId === count.combatId && tag.round === count.round : Date.now() - tag.at < 60000));
            const sinceDone = () => { const all = tagged(); const end = all.map(({ tag }) => tag.last).lastIndexOf(true); return all.slice(end + 1); };
            const done = new Set(sinceDone().map(({ tag }) => tag.index));
            for (const [index, card] of plan.atUse.entries()) {
                if (done.has(index)) continue;
                const last = index === plan.atUse.length - 1;
                const tag = { key: useKey, target: targetId, combatId: count?.combatId ?? null, round: count?.round ?? null, at: Date.now(), index, last, attempt };
                const posted = await postCard({ plan: { ...card, beforeUse: tag, ...(last && count ? { useCount: count } : {}) }, item, sourceActor: item.actor, sourceToken, tokens: at(card), warning: (card.notes ?? []).join(" ") || null }).catch(() => null)
                    ?? tagged().find(({ tag: other }) => other.attempt === attempt && other.index === index) ?? null;
                if (!posted) {
                    const missing = plan.atUse.filter((_, other) => other >= index && !done.has(other)).map((part) => part.manual).filter(Boolean);
                    await noteToGM(item.actor, sourceToken, [`<strong>${htmlEscape(item.name)}</strong>: a card didn't post, and its Strike isn't armed.${missing.length ? ` By hand: ${htmlEscape(missing.join("; "))}.` : ""} Using it again posts only what's missing.`]);
                    return;
                }
                done.add(index);
                atUseTags.push(tag);
                if (atUseTags.length > 200) atUseTags.shift();
            }
            if (count) atUseUsed.set(useKey, { combatId: count.combatId, round: count.round });
        } finally { atUseBusy.delete(useKey); }
    }
    // (Follow-up audit C3-move-manual: its Leap or Step, a card for the GM to place on the canvas.)
    // (Astra's move rechecks: the card and the use bound by an id — its Strike recorded against that use, its required move read from that card.)
    const moveUse = plan?.builtin === "strike-activity" && plan.moves?.length && sourceToken ? (globalThis.foundry?.utils?.randomID?.() ?? Math.random().toString(36).slice(2)) : null;
    const moveCard = moveUse ? await postMoves({ item, plan, sourceToken, target: plan.bindTarget && chosenTargets.length === 1 ? chosenTargets[0] : null, useId: moveUse }) : null;
    // (Batch 108: what its Strike gains for the roll — deadly or fatal, counting as more attacks — a note for the GM.)
    // (Batch 109: only at an animal or humanoid, Flay's.)
    // (Batch 112: what its text leaves the GM — the armor it damages, the cover it ignores.)
    if (plan?.builtin === "strike-activity" && (plan.deadly || plan.fatal || plan.countsAs > 1 || plan.targetTraits?.length || plan.attackBonus || plan.notes?.length)) await noteToGM(item.actor, sourceToken, [`<strong>${item.name}</strong>: ${[plan.targetTraits?.length ? `only at ${plan.targetTraits.map((trait) => (/^[aeiou]/.test(trait) ? `an ${trait}` : `a ${trait}`)).join(" or ")}` : null, plan.attackBonus ? `its Strike at ${plan.attackBonus > 0 ? "+" : "−"}${Math.abs(plan.attackBonus)} to the attack roll` : null, plan.deadly ? `its Strike gains deadly d${plan.deadly}` : null, plan.fatal ? `its Strike gains fatal d${plan.fatal}` : null, plan.countsAs > 1 ? `it counts as ${plan.countsAs} attacks for the multiple attack penalty` : null].filter(Boolean).join("; ") || (plan.strikes?.length > 1 ? `${plan.strikes.length} Strikes as usual` : "its Strike as usual")}.`, ...(plan.notes ?? [])]);
    // A Strike activity with more on a hit (Intimidating Strike): its results wait for the creature's Strike.
    // (C3-move-manual recheck: a Strike whose only extra is its sheet's own switch — Gaseous Smash's — armed and bound here too.)
    if (plan?.builtin === "strike-activity" && (plan.hitAction || plan.series || plan.nativeToggle || activityRider(plan, { targetProne: true, targetTraits: (plan.onHit?.vsTraits ?? []).flatMap((entry) => entry.traits) }))) {
        // (Follow-up audit A2, Overhand Smash: its sheet's own toggle on for this Strike — put back after its damage, a miss, or the wait running out.)
        // (Recheck 103: the old use retired first, its own toggle back — then this one armed. Bound to its token and encounter turn whoever
        // owns the toggle.)
        await retirePending(item.actor.uuid);
        // (Recheck 104: an earlier use's toggle still waiting for its damage — put back now; its late damage then lacks the bonus, said so.)
        await releaseArmed(item.actor.uuid, null, sourceToken);
        // (Recheck B2 2: an earlier Visceral Reap's unknown bleed asked now, on its own.)
        closeSweep(item.actor.uuid);
        const toggle = plan.nativeToggle ? await armToggle(item, plan.nativeToggle, sourceToken, plan.strike, plan.series?.count ?? 1) : null;
        const at = Date.now();
        await setPending(item.actor.uuid, { item, plan, token: sourceToken, at, moveUse, moveCard: moveCard?.id ?? null, turn: turnKey(sourceToken), bound: Boolean(plan.nativeToggle || plan.series || plan.bound), ...(plan.bindTarget && chosenTargets.length === 1 ? { boundTarget: uuidOf(chosenTargets[0]), boundActor: chosenTargets[0].actor?.uuid ?? null } : {}), ...(toggle ? { toggle } : {}), ...(plan.series?.sweep ? { useTargets: [...chosenTargets] } : {}) });
        if (plan.series && (plan.series.count > 2 || plan.series.maneuvers)) await seriesEndNote(item, sourceToken, at);
        // (Recheck B2: an earlier use's counter, still waiting for its last damage, gone before this use's first Strike; and any other module
        // counter from an earlier use.)
        const earlier = seriesCounters.get(item.actor.uuid);
        if (earlier && earlier.pending !== pendingActivities.get(item.actor.uuid)) await releaseCounter(item.actor, earlier.pending);
        if (plan.series?.hitCounter && pendingActivities.get(item.actor.uuid)?.at === at) await raiseHitCounter(item.actor, pendingActivities.get(item.actor.uuid), 0, item.name);
        if (plan.dictum) {
            await noteToGM(item.actor,sourceToken,["Roll the deepmouth's melee Jaws Strike. Leave the damage switch off. Measure from " +
                plan.originName + " and resolve reactions there as though it made the Strike."]);
            return true;
        }
        if (plan.nightmare) {
            await noteToGM(item.actor,sourceToken,["Make a melee Dagger Strike. Leave the Nightmarish Attack switch off."]);
            return true;
        }
        if (plan.howl) {
            await noteToGM(item.actor, sourceToken, ["Make the ranged Jax Strike against the chosen foe. On a hit the emanation is centred on that foe."]);
            return true;
        }
        if (plan.damageStrike) {
            await noteToGM(item.actor, sourceToken, plan.notes);
            return true;
        }
        if (plan.hitAction) {
            await noteToGM(item.actor, sourceToken, [hitInstructions(item, plan)]).catch(() => ui.notifications.warn(hitInstructions(item, plan)));
            return true;
        }
    }
    // (Saves audit, Strike: an adventure creature's Strike activity no reader takes — its Strike from the sheet as usual, PF2e's own roll; the
    // printed words to the GMs, and the Strike's degree when it lands.)
    if (plan?.builtin === "strike-activity" && plan.strikeAssist) {
        // (Recheck 22: which Strike in its words — any of its Strikes, a melee one, a ranged one, a named one; what comes before the roll first.)
        const safe = htmlEscape;
        const which = plan.anyStrike ? "any of its Strikes (weapon or natural)" : plan.strike === "ranged" ? "a ranged Strike" : plan.strike ? `its ${plan.strikeRanged === true ? "ranged " : plan.strikeRanged === false ? "melee " : ""}${safe(plan.strike)} Strike` : "a melee Strike";
        await noteToGM(item.actor, sourceToken, [plan.before ? `<strong>${safe(item.name)}</strong>, before the Strike: ${safe(plan.before)}` : null, `<strong>${safe(item.name)}</strong>: make ${which} from its sheet as usual; its result is noted here.`, `As printed — for the GM: ${safe(plan.gmText)}`].filter(Boolean));
        await setPending(item.actor.uuid, { item, plan, token: sourceToken, at: Date.now(), ...(plan.bindTarget && chosenTargets.length === 1 ? { boundTarget: uuidOf(chosenTargets[0]), boundActor: chosenTargets[0].actor?.uuid ?? null } : {}) });
    }
    // It casts a spell or has its effects (Dominate, Turn to Mist): a card to cast it through PF2e, at the ability's rank and DC.
    if (plan?.builtin === "cast-spell") {
        const spell = plan.spell?.uuid ? await fromUuid(plan.spell.uuid).catch(() => null) : null;
        const state = createCastCard({
            plan,
            ability: { name: item.name, uuid: item.uuid },
            source: { actorUuid: item.actor.uuid, tokenUuid: sourceToken?.document?.uuid ?? sourceToken?.uuid ?? null, name: sourceToken?.name ?? item.actor.name },
            spell: spell ? { uuid: plan.spell.uuid, name: spell.name } : null,
            rank: plan.rank ?? (spell ? defaultRank(spell, item.actor) : null),
            dc: plan.dc ?? spellDC(item.actor),
            warning
        });
        // (Recheck 25: a hidden caster's cast card — the GMs', unnamed, as any card's; PF2e's own spell post after Cast too, below.)
        const hidden = hiddenTokenOf(sourceToken);
        if (hidden) state.sourceHidden = true;
        const gms = (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id);
        await ChatMessage.create({ content: cardHTML(state), speaker: hidden ? { alias: "GM" } : ChatMessage.getSpeaker({ actor: item.actor, token: sourceToken ?? undefined }), ...(hidden ? { whisper: gms } : {}), flags: { [MODULE_ID]: { [FLAG]: state } } });
        return;
    }
    // No card to apply: its recharge starts as it's used.
    if (formula) await noteToGM(item.actor, sourceToken, [warning, await startRecharge({ actor: item.actor, item, formula, tokenUuid: sourceToken?.document?.uuid ?? sourceToken?.uuid ?? null })].filter(Boolean));
}

// (Recheck 30) Each combatant's module effects marked for the end of the turn they were used on: deleted once that turn is over (or the
// encounter is gone); a manual switch, a later use, anything else untouched.
export async function retireTurnEffects(combat, ended = false, only = null) {
    // (Recheck 31: a combatant removed from the encounter — its own marks, by its actor, as it goes.)
    for (const combatant of only ? [only] : combat?.combatants ?? []) {
        const actor = combatant.actor;
        const done = (actor?.itemTypes?.effect ?? []).filter((effect) => {
            const mark = effect.flags?.[MODULE_ID]?.turnEnd;
            return mark && mark.combatId === combat.id && mark.combatantId === combatant.id && (ended || mark.round !== combat.round || mark.turn !== combat.turn);
        }).map((effect) => effect.id);
        if (done.length) await actor.deleteEmbeddedDocuments("Item", done);
    }
}

async function selfPetrifyNow(item, plan, sourceToken) {
    const actor = sourceToken?.actor ?? item.actor;
    const gms = (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id);
    const say = (line) => Promise.resolve(ChatMessage.create({ content: `<p><strong>${htmlEscape(item.name)}</strong>: ${line}</p>${plan.gmText ? `<p>As printed: ${htmlEscape(plan.gmText)}</p>` : ""}`, speaker: { alias: "GM" }, whisper: gms })).catch(() => null);
    const conditions = () => [...(actor?.itemTypes?.condition ?? [])].filter((condition) => condition.slug === "petrified");
    const marked = conditions().filter((condition) => condition.flags?.[MODULE_ID]?.selfPetrify === item.id);
    if (marked.length) {
        if (!plan.ends) return say("it's already Petrified by this; ending it is the GM's.");
        await actor.deleteEmbeddedDocuments("Item", marked.map((condition) => condition.id)).catch(() => null);
        // (Recheck 34: read back — reported ended only when it's gone.)
        if (conditions().some((condition) => marked.some((entry) => entry.id === condition.id))) return say("its Petrified from this couldn't be removed — remove Petrified by hand.");
        return say("its Petrified from this ends.");
    }
    if (conditions().length) return say("it's already Petrified (not from this) — nothing changed.");
    await actor.increaseCondition("petrified");
    const made = conditions()[0];
    if (!made) return say("PF2e didn't add Petrified — add it by hand.");
    await Promise.resolve(made.update({ [`flags.${MODULE_ID}.selfPetrify`]: item.id })).catch(() => null);
    if (conditions().find((condition) => condition.id === made.id)?.flags?.[MODULE_ID]?.selfPetrify !== item.id) return say(`it's Petrified, but the mark couldn't be saved — ${plan.ends ? `using ${htmlEscape(item.name)} again won't end it; ` : ""}remove Petrified by hand when it ends.`);
    return say(`it's Petrified${plan.ends ? `; use ${htmlEscape(item.name)} again to end it` : ""}. The creatures it holds are the GM's.`);
}

// (State family) The printed words to the GM, "Can it do this now?": true to go on; no dialog or a no, a GM note and false.
// (Recheck 37: who holds a creature — PF2e's Grabbed doesn't say; the module's own grab Effect does.) "known": this holder's; "other": another's;
// "unknown": Grabbed or Restrained with no holder recorded; "no": not held, or on another Level.
export function holdState(holder, other) {
    const otherDoc = other?.document ?? other;
    const actor = otherDoc?.actor ?? other?.actor;
    if (!actor || !holder || !sameLevel(holder, otherDoc) || (holder.parent && otherDoc?.parent && holder.parent !== otherDoc.parent && holder.parent.id !== otherDoc.parent.id)) return "no";
    const swallowed = (actor.itemTypes?.effect ?? []).some((effect) => effect.flags?.[MODULE_ID]?.swallowed);
    if (!["grabbed", "restrained"].some((slug) => (actor.itemTypes?.condition ?? []).some((entry) => entry.slug === slug && entry.active !== false)) || swallowed) return "no";
    const knownBy = (actor.itemTypes?.effect ?? []).filter((effect) => ["grabbed", "restrained"].includes(effect.flags?.[MODULE_ID]?.timedCondition?.slug)).map((effect) => effect.flags[MODULE_ID].timedCondition.sourceActorUuid).filter(Boolean);
    if (!knownBy.length) return "unknown";
    return knownBy.includes(holder.actor?.uuid) ? "known" : "other";
}

// (Recheck 38) What a held card's creature is held by when it's posted: its Grabbed/Restrained condition ids, and the holder its grab Effect names.
// (Recheck 45: with ability, that ability's own grab Effects only — Ripping Grab's "it has a creature Grabbed using this action".)
// (Recheck 46: one rule, here and in the renewal — a key says whose it is; only an Effect without a key (made before keys) goes by its name.)
const grabKey = (effect) => effect.flags?.[MODULE_ID]?.timedCondition?.ability ?? null;
export function ownGrab(effect, ability) {
    if (!ability) return true;
    const key = grabKey(effect);
    return key ? key === (ability.uuid ?? ability.name) : String(effect.name ?? "").startsWith(`${ability.name}: `);
}
// (Recheck 46: an Effect named for this ability but keyed to another — not this hold, and not one to add a second beside.)
const grabConflict = (effect, ability) => Boolean(grabKey(effect)) && grabKey(effect) !== (ability.uuid ?? ability.name) && String(effect.name ?? "").startsWith(`${ability.name}: `);
function holdBinding(target, hold, holderUuid = null, ability = null) {
    const actor = (target?.document ?? target)?.actor ?? target?.actor;
    // (Recheck 39: this holder's grab Effects only — another's surviving one isn't this hold.)
    const effects = (actor?.itemTypes?.effect ?? []).filter((effect) => ["grabbed", "restrained"].includes(effect.flags?.[MODULE_ID]?.timedCondition?.slug) && (!holderUuid || effect.flags[MODULE_ID].timedCondition.sourceActorUuid === holderUuid) && ownGrab(effect, ability)).map((effect) => effect.id ?? null).filter(Boolean);
    // (Recheck 40: every Grabbed or Restrained, a suppressed duplicate too — PF2e shows one of several; where this holder's Effect granted its own,
    // that one only.)
    const all = (actor?.itemTypes?.condition ?? []).filter((entry) => ["grabbed", "restrained"].includes(entry.slug) && entry.id);
    const granted = all.filter((entry) => effects.includes(entry.flags?.pf2e?.grantedBy?.id));
    // (Recheck 41: a hold of unknown source — the Grabbed shown now, not a suppressed duplicate that could take its place.)
    const shown = all.filter((entry) => entry.active !== false);
    const conditions = (granted.length ? granted : hold === "unknown" ? shown : all).map((entry) => entry.id);
    return { hold, conditions, all: all.map((entry) => entry.id), active: shown.map((entry) => entry.id), effects, holder: holderUuid, ...(ability ? { ability } : {}) };
}
function heldStill(holder, target, binding) {
    const now = holdState(holder, target);
    if (now === "no" || now === "other") return false;
    if (!binding) return true;
    const current = holdBinding(target, now, binding.holder ?? holder.actor?.uuid ?? null, binding.ability ?? null);
    // (The same Grabbed or Restrained it had — not a new one in its place; a known holder's grab Effect still there; an unknown hold still unknown.)
    // (Recheck 41: an unknown hold's bound Grabbed still the one shown; a known holder's own, shown or suppressed.)
    const present = binding.hold === "unknown" ? current.active : current.all;
    if (binding.conditions.length && !binding.conditions.some((id) => present.includes(id))) return false;
    if (binding.hold === "known" && (now !== "known" || (binding.effects.length && !binding.effects.some((id) => current.effects.includes(id))))) return false;
    if (binding.hold === "unknown" && now !== "unknown") return false;
    return true;
}

// For Body Strike select the grabbed creature and the attack target. When
// both are held the GM must identify which one is being swung.
async function bodyCard(item, plan, sourceToken, tokens) {
    const source = sourceToken?.document ?? sourceToken;
    const refused = recipientRefusal({ recipient: { count: 2, within: plan.recipient.within } }, item.name, source, tokens);
    if (refused) return ui.notifications.warn("Select the grabbed creature and the Strike target. " + refused);
    const docs = tokens.map(t => t.document ?? t);
    if (new Set([source, ...docs].map(t => t.actor.uuid)).size !== 3) return ui.notifications.warn("Body Strike needs three different creatures including the attacker.");
    const choices = docs.filter(t => ["known", "unknown"].includes(holdState(source, t)));
    if (!choices.length) return ui.notifications.warn("The attacker must have one of these creatures grabbed.");
    for (const held of choices) {
        const victim = { token: held.uuid, actor: held.actor.uuid, binding: holdBinding(held, holdState(source, held), source.actor.uuid) };
        const target = docs.find(t => t !== held);
        const actorUuid = target.actor.uuid;
        if (!await confirmWords(item, source, "Body Strike", "Is " + held.name + " held by " + source.name + " and swung at " + target.name + "?")) continue;
        if (target.actor?.uuid !== actorUuid || held.actor?.uuid !== victim.actor || !heldStill(source, held, victim.binding)) return ui.notifications.warn("The target or hold changed.");
        return postCard({ plan: { ...plan, heldVictim: victim }, sourceActor: item.actor, sourceToken, item, tokens: [target], gmOnly: hiddenTokenOf(held) });
    }
}

async function bodyParticipants(state) {
    const victim = state.plan.heldVictim;
    const [source, target, held] = await Promise.all([state.source.tokenUuid, state.targets[0].tokenUuid, victim.token].map(uuid => fromUuid(uuid)));
    if (!source || !held || !target || source.actor?.uuid !== state.source.actorUuid || target.actor?.uuid !== state.targets[0].actorUuid ||
        held.actor?.uuid !== victim.actor || !heldStill(source, held, victim.binding) ||
        recipientRefusal({ recipient: { count: 2, within: state.plan.recipient.within } }, state.ability.name, source, [held, target]))
        throw new Error("Body Strike's hold, reach or creatures changed. Nothing applied.");
    return held;
}

async function confirmHold(item, sourceToken, target, plan) {
    return confirmWords(item, sourceToken, `${plan.requires ? `Requirements: ${plan.requires}. ` : ""}PF2e doesn't record who holds ${target.name}.`, `Is ${target.name} held by ${sourceToken?.name ?? item.actor.name}, as that says?`);
}

async function confirmWords(item, sourceToken, words, question) {
    const DialogV2 = foundry?.applications?.api?.DialogV2;
    if (!DialogV2?.confirm) { await noteToGM(item.actor, sourceToken, [`<strong>${htmlEscape(item.name)}</strong>: ${htmlEscape(words)} ${htmlEscape(question)} — not used.`]); return false; }
    const yes = await DialogV2.confirm({ window: { title: item.name }, content: `<p>${htmlEscape(words)}</p><p>${htmlEscape(question)}</p>` }).catch(() => false);
    if (!yes) await noteToGM(item.actor, sourceToken, [`<strong>${htmlEscape(item.name)}</strong>: not used — the GM said no.`]);
    return Boolean(yes);
}

async function confirmPrinted(item, sourceToken, plan) {
    const DialogV2 = foundry?.applications?.api?.DialogV2;
    // (Recheck 43: no printed text kept — the requirement it names, "It is Wheels Up".)
    const printed = htmlEscape(plan.gmText || (plan.requires ? `Requirement: ${plan.requires}.` : ""));
    if (!DialogV2?.confirm) { await noteToGM(item.actor, sourceToken, [`<strong>${htmlEscape(item.name)}</strong>, as printed: ${printed} — ${plan.nativeToggle ? "turn it on from its sheet if it can" : "use it again once it can"}.`]); return false; }
    const yes = await DialogV2.confirm({ window: { title: item.name }, content: `<p>${printed}</p><p>Can it do this now?</p>` }).catch(() => false);
    if (!yes) await noteToGM(item.actor, sourceToken, [`<strong>${htmlEscape(item.name)}</strong>: not used — the GM said it can't now.`]);
    return Boolean(yes);
}

// The effect of a self-buff on its Strikes (batch 37), on the monster the GM used it from; a GM note when it can't be made.
async function strikeBuff(item, plan, sourceToken) {
    const actor = sourceToken?.actor ?? item.actor;
    const strikes = actor.itemTypes.melee.map((melee) => ({ name: melee.name, slug: melee.slug ?? null, isRanged: !!melee.isRanged }));
    // (Its own switch, when PF2e gives it one: turned on for its time.)
    // (State family: only the switches the plan names, when it names them.)
    const named = Array.isArray(plan.model?.toggle) ? new Set(plan.model.toggle) : null;
    const toggles = (item.system?.rules ?? []).filter((rule) => rule?.key === "RollOption" && rule.toggleable && rule.option && (!named || named.has(rule.option))).map((rule) => ({ domain: rule.domain ?? "all", option: rule.option }));
    const data = strikeBuffEffect(plan, { name: item.name, img: item.img, strikes, uuid: item.uuid, toggles });
    if (!data) return noteToGM(item.actor, sourceToken, [`${item.name}: add its extra damage to ${plan.strike ? `the ${plan.strike} Strikes` : "the Strikes"} by hand.`]);
    const combat = game.combat;
    data.system.start = { value: game.time.worldTime, initiative: combat?.started ? combat.combatant?.initiative ?? null : null };
    if (plan.nativeToggle) {
        // (Recheck 30: the effect says where it came from and what's printed, for the GM — PF2e's switch is on; the rest is theirs.)
        // (Recheck 30, Arcane Cascade: "when she enters this stance … gains 6 temporary Hit Points" — PF2e's TempHP on the ability waits for the
        // switch but grants only at a turn's start; the entry's on the effect's creation, once.)
        const entry = (item.system?.rules ?? []).find((rule) => rule?.key === "TempHP" && Number.isFinite(Number(rule.value)) && named && JSON.stringify(rule.predicate ?? []).match(/"([^"]+)"/g)?.some((word) => named.has(word.slice(1, -1))));
        if (entry) data.system.rules.push({ key: "TempHP", value: Number(entry.value), events: { onCreate: true, onTurnStart: false } });
        data.system.description = { value: `<p>@UUID[${item.uuid}]{${htmlEscape(item.name)}}</p><p>${htmlEscape(plan.gmText ?? "")}</p>` };
        // (Recheck 30: "until the end of its turn" — PF2e keeps a 0-round effect into the next turns; the module retires this one as the turn it
        // was used on ends, the round seam and the encounter's end included.)
        // (The encounter whose turn it is now — any started one, not just the viewed scene's game.combat.)
        // (Recheck 31: the source token's full uuid first — two tokens of one linked actor in two encounters; the actor only with no token
        // identity, and only when one encounter's turn is its.)
        const tokenUuid = (sourceToken?.document ?? sourceToken)?.uuid ?? null;
        const fights = [...new Set([...(game.combats?.contents ?? game.combats ?? []), ...(combat ? [combat] : [])])].filter((entry) => entry?.started && entry.combatant);
        const byActor = tokenUuid ? [] : fights.filter((entry) => entry.combatant.actor === actor);
        const fight = tokenUuid ? fights.find((entry) => (entry.combatant.token?.uuid ?? null) === tokenUuid) : byActor.length === 1 ? byActor[0] : null;
        // (Recheck 32: no token and its turn in two encounters at once — which turn it ends with can't be told: used from its token instead.)
        if (plan.model?.rounds === 0 && !tokenUuid && byActor.length > 1) { await noteToGM(item.actor, sourceToken, [`<strong>${htmlEscape(item.name)}</strong>: it's this creature's turn in more than one encounter — use it from its token so it ends with the right turn.`]); return false; }
        if (fight) data.system.start = { value: game.time.worldTime, initiative: fight.combatant.initiative ?? null };
        if (plan.model?.rounds === 0 && fight) data.flags[MODULE_ID].turnEnd = { combatId: fight.id, combatantId: fight.combatant.id, round: fight.round, turn: fight.turn };
    }
    // (Earlier copies of it end.)
    const old = actor.itemTypes.effect.filter((effect) => effect.flags?.[MODULE_ID]?.strikeBuff && effect.slug === data.system.slug).map((effect) => effect.id);
    if (old.length) await actor.deleteEmbeddedDocuments("Item", old);
    const made = await actor.createEmbeddedDocuments("Item", [data]);
    return Array.isArray(made) && made.length > 0;
}

// A spell an ability casts, with no rank given: half the creature's level rounded up (as its focus spells and cantrips), not
// below the spell's own rank.
function defaultRank(spell, actor) {
    const half = Math.min(10, Math.max(1, Math.ceil(Number(actor.level ?? 1) / 2)));
    return spell.isCantrip ? half : Math.max(Number(spell.system?.level?.value ?? 1), half);
}

// The creature's spell DC: its best spellcasting entry's, or null.
function spellDC(actor) {
    const dcs = [...(actor.spellcasting ?? [])].filter((entry) => entry.isOfType?.("spellcastingEntry")).map((entry) => Number(entry.statistic?.dc?.value)).filter(Number.isFinite);
    return dcs.length ? Math.max(...dcs) : null;
}

// (Recheck 26: a cast card's audience, read again whenever it moves on — its source hidden now or before (anonymous, the GMs'), or a
// hidden creature on it (the GMs', the source still named); written in the same update as what it shows, and PF2e's own spell post
// GM-only for either.)
async function castPrivacy(state, tokens = []) {
    const token = state.source?.tokenUuid ? await fromUuid(state.source.tokenUuid).catch(() => null) : null;
    const sourceHidden = Boolean(state.sourceHidden || hiddenTokenOf(token));
    return { sourceHidden, gmOnly: Boolean(sourceHidden || state.gmOnly || tokens.some(hiddenTokenOf)) };
}
const castAudience = ({ sourceHidden, gmOnly }) => ({ ...(gmOnly ? { whisper: (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id) } : {}), ...(sourceHidden ? { speaker: { alias: "GM" } } : {}) });
const castMarked = (state, { sourceHidden, gmOnly }) => ({ ...state, ...(sourceHidden ? { sourceHidden: true } : {}), ...(gmOnly ? { gmOnly: true } : {}) });
const castOptions = (rank, { gmOnly }) => ({ rank, consume: false, ...(gmOnly ? { messageMode: "gm" } : {}) });

// Cast: through PF2e, at the card's rank, which posts the spell's card (the spell module resolves it as it does any cast);
// nothing is spent. The creature's own copy of the spell when it has one at that DC (a vampire's innate Dominate), or else
// the spell from an innate spellcasting entry of the ability's own (made on the first use, its DC and attack kept up to date).
async function castFromCard(message, state, data) {
    if (state?.kind !== "cast" || state.status !== "open") return null;
    const actor = await fromUuid(state.source.actorUuid);
    if (!actor) throw new Error("The creature isn't there any more.");
    // (Batch 275, Endless Spellscales: a spell the GM names on the card — found by name in PF2e's spells, within the ability's rank and rarity.)
    if (state.pick && !state.spell?.uuid) {
        const named = String(data.spell ?? "").trim().toLowerCase();
        if (!named) throw new Error("Name the spell first.");
        // (Batch 276, Emotional Frenzy: one of its own spells — the creature must have it.)
        if (state.pick.own) {
            // (A name without its sheet suffix too: "fear" for "Fear (At Will)".)
            const mine = actor.itemTypes.spell.find((spell) => spell.name.toLowerCase() === named) ?? actor.itemTypes.spell.find((spell) => spell.name.toLowerCase().replace(/\s*\([^)]*\)\s*$/, "") === named);
            if (!mine) throw new Error(`${actor.name} has no spell called "${data.spell}".`);
            // (Batch 286, Two Step Waltz: one of its cantrips.)
            if (state.pick.cantrip && !(mine.isCantrip ?? (mine.system?.traits?.value ?? []).includes("cantrip"))) throw new Error(`${mine.name} isn't a cantrip.`);
            state = { ...state, spell: { uuid: mine.sourceId ?? mine._stats?.compendiumSource ?? mine.uuid, name: mine.name }, dc: mine.spellcasting?.statistic?.dc?.value ?? state.dc };
        } else {
            const pack = game.packs.get("pf2e.spells-srd");
            const index = pack ? await pack.getIndex({ fields: ["system.level.value", "system.traits.rarity"] }) : null;
            const found = index ? [...index].find((entry) => entry.name.toLowerCase() === named) : null;
            if (!found) throw new Error(`No spell called "${data.spell}" in PF2e's spells.`);
            if (state.pick.maxRank && Number(found.system?.level?.value) > state.pick.maxRank) throw new Error(`${found.name} is above rank ${state.pick.maxRank}.`);
            if (state.pick.rarity === "common" && (found.system?.traits?.rarity ?? "common") !== "common") throw new Error(`${found.name} isn't a common spell.`);
            state = { ...state, spell: { uuid: found.uuid ?? `Compendium.pf2e.spells-srd.Item.${found._id}`, name: found.name } };
        }
    }

    const source = (await fromUuid(state.spell.uuid).catch(() => null))?.toObject();
    if (!source) throw new Error(`${state.spell.name} isn't in PF2e's compendium.`);
    const cantrip = (source.system?.traits?.value ?? []).includes("cantrip");
    const rank = Math.min(10, Math.max(Number(source.system?.level?.value ?? 1), Number(data.rank) || state.rank || 1));
    const dc = Number(data.dc) || state.dc || 10;
    const attack = state.attack ?? dc - 10;
    // A hazard (PF2e gives hazards no spells): the spell module's plan for the spell, from the core's registry, as a save card
    // at the ability's DC for the creatures targeted now.
    if (actor.type === "hazard") return hazardCast(message, state, { rank, dc });
    const own = actor.itemTypes.spell.find((spell) => (spell.sourceId ?? spell._stats?.compendiumSource) === state.spell.uuid && !spell.flags?.[MODULE_ID]?.abilityCast
        && spell.spellcasting?.isOfType?.("spellcastingEntry") && Number(spell.spellcasting.statistic?.dc?.value) === dc && (state.attack == null || Number(spell.spellcasting.statistic?.check?.mod) === attack));
    // (Recheck 25/26: a caster hidden now or before — PF2e's own post for the GMs only, the receipt too.)
    const privacy = await castPrivacy(state);
    if (own) await own.spellcasting.cast(own, castOptions(rank, privacy));
    else {
        const key = state.ability.uuid ?? `${actor.uuid}:${state.ability.name}`;
        let entry = actor.itemTypes.spellcastingEntry.find((candidate) => candidate.flags?.[MODULE_ID]?.abilityCast === key);
        if (!entry) {
            // (Its tradition: the text's, the creature's own innate magic's, or the spell's first.)
            const tradition = state.tradition ?? actor.itemTypes.spellcastingEntry.find((candidate) => !candidate.flags?.[MODULE_ID]?.abilityCast)?.system?.tradition?.value ?? source.system?.traits?.traditions?.[0] ?? "arcane";
            [entry] = await actor.createEmbeddedDocuments("Item", [{ name: `${state.ability.name} (ability)`, type: "spellcastingEntry", flags: { [MODULE_ID]: { abilityCast: key } },
                system: { tradition: { value: tradition }, prepared: { value: "innate" }, spelldc: { dc, value: attack } } }]);
        } else if (Number(entry.system.spelldc?.dc) !== dc || Number(entry.system.spelldc?.value) !== attack) {
            await entry.update({ "system.spelldc.dc": dc, "system.spelldc.value": attack });
        }
        entry = actor.items.get(entry.id);
        let spell = actor.itemTypes.spell.find((candidate) => candidate.system?.location?.value === entry.id && candidate.flags?.[MODULE_ID]?.abilityCast === state.spell.uuid);
        if (!spell) {
            delete source._id;
            source.system.location = { value: entry.id, ...(cantrip ? {} : { heightenedLevel: rank }) };
            foundry.utils.setProperty(source, `flags.${MODULE_ID}.abilityCast`, state.spell.uuid);
            [spell] = await actor.createEmbeddedDocuments("Item", [source]);
        } else if (!cantrip && Number(spell.system.location?.heightenedLevel) !== rank) {
            await spell.update({ "system.location.heightenedLevel": rank });
        }
        await entry.cast(actor.items.get(spell.id), castOptions(rank, privacy));
    }
    const lines = [`Cast ${state.spell.name} at rank ${rank} (DC ${dc}${state.attack != null ? `, +${attack}` : ""}).`];
    const item = state.ability.uuid ? await fromUuid(state.ability.uuid).catch(() => null) : null;
    const formula = item ? rechargeFormula(item) : null;
    if (item && formula) lines.push(await startRecharge({ actor: item.actor, item, formula, tokenUuid: state.source.tokenUuid }));
    const next = castMarked({ ...state, rank, dc, status: "cast", results: lines }, privacy);
    return message.update({ content: cardHTML(next), [`flags.${MODULE_ID}.${FLAG}`]: next, ...castAudience(privacy) });
}

async function hazardCast(message, state, { rank, dc }) {
    const core = game.modules.get(CORE_ID)?.api;
    const spell = await fromUuid(state.spell.uuid).catch(() => null);
    const prepared = core && spell ? await core.registry.preparePlan(spell).catch(() => null) : null;
    const plan = prepared?.plan ? foundry.utils.deepClone(prepared.plan) : null;
    const check = plan?.resolution?.check;
    if (!plan || check?.roll !== "save") throw new Error(`a hazard can't cast ${state.spell.name} through PF2e, and it has no save to roll here: resolve it by hand.`);
    check.against = { dc: "fixed", value: dc };
    const tokens = [...game.user.targets];
    if (!tokens.length) throw new Error("Target the creatures first.");
    const next = createCard({ plan, ability: { name: `${state.ability.name} (${state.spell.name})`, uuid: state.ability.uuid }, source: state.source, targets: tokens.map((token) => targetEntry(token, cardCheck(plan))), warning: state.warning });
    next.castRank = rank;
    // (Recheck 27, Cursed Metamorphosis: an incapacitation spell's effect level is twice the rank it's cast at — 14 at rank 7, not the hazard's
    // own 12 — on the GM's roll and the owner's alike.)
    if (next.check?.incapacitation) next.check = { ...next.check, effectLevel: 2 * rank };
    // (Recheck 28: the spell's safe traits — curse, polymorph — on the card's check, so the GM's roll carries what the owner's does.)
    if (next.check) { const traits = saveTraitsOf(next); if (traits.length) next.check = { ...next.check, traits }; }
    // (Recheck 26: a hidden creature among the targets makes it the GMs' in the same write that names it — the source still named unless
    // it is hidden; the players' visible creatures keep their own rows on a companion.)
    const privacy = await castPrivacy(state, tokens);
    if (privacy.sourceHidden) next.sourceHidden = true;
    if (privacy.gmOnly) next.gmOnly = true;
    const updated = await message.update({ content: cardHTML(next), [`flags.${MODULE_ID}.${FLAG}`]: next, ...castAudience(privacy) });
    // (Recheck 27: a refused write leaves the cast prompt as it was — no companion for a save card that doesn't exist; the GM casts again.)
    const saved = updated ? stateOf(updated) : null;
    if (!saved || saved.kind === "cast") throw new Error("the save card wasn't saved; nothing was posted — press Cast again.");
    if (privacy.gmOnly && saved.check?.kind === "save") await postSaveMirror(updated, saved, tokens, castAudience(privacy).whisper, privacy.sourceHidden).catch((error) => console.warn(`${MODULE_ID} | save mirror`, error));
    return updated;
}

// A Strike activity used (Intimidating Strike): its results wait for the creature's next Strike, by actor (the active GM's
// client; a use more than 10 minutes old is dropped).
const pendingActivities = new Map();
const ACTIVITY_WAIT = 10 * 60 * 1000;
// (Follow-up audit A2; rechecks 102–103) A sheet toggle an activity switched on for its Strike, by actor: { actor, item, domain, option, itemId,
// token, turn, timer, hit }. Put back once — after that Strike's own damage roll (its weapon, token and target), a miss, its encounter's turn
// ending, a new activity replacing it, or ten minutes — and only while it's still on. Every change read back; a failed one told to the GM, the
// record kept to retry. The item carries flags.<module>.armedToggle (read back before the toggle goes on) while it's on, so a reload puts it back.
const armedToggles = new Map();
const toggleOn = (actor, domain, option) => Boolean(actor?.rollOptions?.[domain]?.[option]);
const uuidOf = (token) => token?.document?.uuid ?? token?.uuid ?? null;
// (Recheck 103: the encounter the token itself is in — not the one being viewed.)
function combatOf(token) {
    const doc = token?.document ?? token;
    if (!doc) return null;
    const combats = game.combats ? [...(game.combats.contents ?? game.combats)] : [game.combat].filter(Boolean);
    return combats.find((combat) => combat?.started && inCombat(combat, doc)) ?? null;
}
// (Recheck 110: one test of a token's place in an encounter — its token and its scene together, wherever either is told.)
function inCombat(combat, token) {
    const doc = token?.document ?? token;
    if (!combat || !doc?.id) return false;
    return (combat.combatants ? [...combat.combatants] : [combat.combatant]).filter(Boolean).some((each) => {
        const sceneId = each.sceneId ?? each.token?.parent?.id ?? combat.scene?.id ?? null;
        return (each.tokenId ?? each.token?.id) === doc.id && (!sceneId || !doc.parent?.id || sceneId === doc.parent.id);
    });
}
// (Rechecks 102–103: the encounter turn a Strike or use belongs to — "combat:round:turn" of the token's own encounter; null out of one.)
const turnOfCombat = (combat) => (combat?.started ? `${combat.id}:${combat.round}:${combat.turn}` : null);
const turnKey = (token) => turnOfCombat(combatOf(token));
// (Still the same turn: the same encounter key, or out of an encounter both times. A use in an encounter that has since ended isn't.)
const sameTurn = (then, token) => (then ?? null) === turnKey(token);
async function setToggle(actor, record, value) {
    record.settling = true;
    try { await actor.toggleRollOption(record.domain, record.option, record.itemId, value); } catch { /* read back below */ } finally { record.settling = false; }
    return toggleOn(actor, record.domain, record.option) === value;
}
const flagOf = (item) => item?.flags?.[MODULE_ID]?.armedToggle ?? null;
// (Recheck 106: one item's marker writes one at a time, in order; a write reads back by its id, and a clear clears only the marker it names —
// a newer marker written meanwhile stays. Nothing queued waits on anything else queued, so an updateItem callback can't deadlock it.)
const markerQueues = new Map();
function withMarker(item, work) {
    const key = item?.uuid ?? item;
    // (Recheck 107: an earlier write Foundry hasn't settled in 10 seconds — this one isn't made (false: failed), never raced past it; the line
    // stays behind the unsettled one.)
    const before = markerQueues.get(key) ?? Promise.resolve();
    const TIMED_OUT = Symbol("timed out");
    const waited = Promise.race([before.then(() => null, () => null), new Promise((resolve) => { const timer = setTimeout(() => resolve(TIMED_OUT), 10000); timer?.unref?.(); })]);
    const run = waited.then((result) => (result === TIMED_OUT ? false : work()));
    const tail = Promise.all([before.catch(() => null), run.catch(() => null)]).then(() => null);
    markerQueues.set(key, tail);
    tail.then(() => { if (markerQueues.get(key) === tail) markerQueues.delete(key); });
    return run;
}
async function setFlagRead(item, value, id = undefined) {
    return withMarker(item, async () => {
        if (!value && id !== undefined && (flagOf(item)?.id ?? null) !== id) return true;
        if (!value && !flagOf(item)) return true;
        await Promise.resolve(value ? item.setFlag?.(MODULE_ID, "armedToggle", value) : item.unsetFlag?.(MODULE_ID, "armedToggle")).catch(() => null);
        return value ? flagOf(item)?.id === value.id && flagOf(item)?.option === value.option : !flagOf(item) || (id !== undefined && (flagOf(item)?.id ?? null) !== id);
    });
}
async function armToggle(item, { domain, option }, sourceToken, strikeName, strikes = 1, hit = null) {
    const actor = item.actor;
    if (!actor?.toggleRollOption || toggleOn(actor, domain, option)) return null;
    const record = { actor, item, domain, option, hit, itemId: item.id, token: uuidOf(sourceToken), turn: turnKey(sourceToken) };
    const fail = `${item.name}: its own damage bonus couldn't be switched on — add it to this Strike's damage by hand.`;
    // (Recheck 103: no toggle on without its recovery flag saved first. Recheck 105: each marker its own id; a stale one it replaces forgotten.)
    record.flagId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    if (!(await setFlagRead(item, { domain, option, id: record.flagId }))) { ui.notifications?.warn?.(fail); return null; }
    staleFlags.delete(item);
    if (!(await setToggle(actor, record, true))) {
        await setFlagRead(item, null, record.flagId);
        ui.notifications?.warn?.(fail);
        return null;
    }
    record.timer = setTimeout(() => restoreToggle(actor.uuid, record).catch(() => null), ACTIVITY_WAIT);
    record.timer?.unref?.();
    armedToggles.set(actor.uuid, record);
    await noteToGM(actor, sourceToken, [`<strong>${htmlEscape(item.name)}</strong>: its damage bonus is on for ${strikes > 1 ? `its ${strikes} Strikes. It goes back off after the last Strike's damage, a miss with the last, another attack between them,` : `this ${htmlEscape(strikeName ?? "")} Strike. It goes back off after that Strike's damage, a miss,`} or the end of this turn — or switch it off on the sheet to cancel.`.replace(/ {2,}/g, " ")]).catch(() => null);
    return record;
}
// (The GM switched it off on the sheet: the activity is cancelled, nothing left to put back.)
export function toggleChanged(actor) {
    if (staleFlags.size) retryStaleFlags().catch(() => null);
    const record = armedToggles.get(actor?.uuid);
    if (!record || record.settling || toggleOn(actor, record.domain, record.option)) return;
    clearTimeout(record.timer);
    armedToggles.delete(actor.uuid);
    if (pendingActivities.get(actor.uuid)?.toggle === record) pendingActivities.delete(actor.uuid);
    setFlagRead(record.item, null, record.flagId ?? null).catch(() => null);
}
async function restoreToggle(actorUuid, only = null) {
    const record = armedToggles.get(actorUuid);
    if (!record || (only && record !== only)) return;
    clearTimeout(record.timer);
    const done = !toggleOn(record.actor, record.domain, record.option) || (await setToggle(record.actor, record, false));
    if (!done) {
        // (Kept to try again at the next turn change, damage roll or reload.)
        record.timer = setTimeout(() => restoreToggle(actorUuid, record).catch(() => null), ACTIVITY_WAIT);
        record.timer?.unref?.();
        ui.notifications?.warn?.(`${record.item?.name ?? "A Strike activity"}: its damage bonus couldn't be switched back off — switch it off on ${record.actor?.name ?? "the creature"}'s sheet.`);
        return;
    }
    if (armedToggles.get(actorUuid) === record) armedToggles.delete(actorUuid);
    if (!(await setFlagRead(record.item, null, record.flagId ?? null))) {
        // (Recheck 104: the bonus is off but its recovery flag stayed — told, and only the flag tried again later; never the toggle.)
        staleFlags.set(record.item, record.flagId ?? null);
        ui.notifications?.warn?.(`${record.item?.name ?? "A Strike activity"}: its bonus is off, but its marker on ${record.actor?.name ?? "the creature"} couldn't be cleared — if you switch the bonus on yourself before it clears, a reload will switch it off again.`);
    }
}
const staleFlags = new Map();
// (Recheck 105: only the very marker left stale — a newer one from a fresh use is never cleared here.)
export async function retryStaleFlags() {
    for (const [item, id] of [...staleFlags]) {
        if (!flagOf(item) || flagOf(item).id !== id) { staleFlags.delete(item); continue; }
        if ((await setFlagRead(item, null, id)) && staleFlags.get(item) === id) staleFlags.delete(item);
    }
}
// (Rechecks 102–103) Every pending activity set through here: the one it replaces retired first — its own toggle record put back, never another's.
async function retirePending(actorUuid) {
    const old = pendingActivities.get(actorUuid);
    if (!old) return;
    pendingActivities.delete(actorUuid);
    if (old.toggle) await restoreToggle(actorUuid, old.toggle);
    await releaseCounter(old.actor ?? old.item?.actor ?? null, old);
}
async function setPending(actorUuid, entry) {
    if (pendingActivities.get(actorUuid) !== entry) await retirePending(actorUuid);
    // (Recheck 104: another activity after a hit whose damage is still unrolled — that toggle back too.)
    await releaseArmed(actorUuid, entry.toggle ?? null, entry.token ?? null);
    pendingActivities.set(actorUuid, entry);
}
// (Recheck 106) The plan when the GM already has its sheet's broad switch on: its die left to the sheet, its notes saying so.
function presetSheetPlan(plan, item) {
    const attack = plan.sheetToggle.attack;
    const note = attack
        ? `Its sheet's ${item.name} switch is already on, so both attack rolls already take the ${String(attack).replace("-", "−")} — don't add it again. Both use its current multiple attack penalty. Switch it off after the second Strike: it applies to every attack while on.`
        : `Its sheet's ${item.name} switch is already on, so the extra damage comes from the sheet — the card adds none. Switch it off after this Strike: it applies to every Strike while on.`;
    return { ...plan, onHit: { ...plan.onHit, damage: [] }, presetSheet: true, notes: [note, ...(plan.notes ?? []).filter((line) => !(plan.sheetNotes ?? []).includes(line))] };
}
// (Rechecks 104–105: one path for a toggle an earlier use left on — put back, and the GM told when that use's damage is still to come.)
async function releaseArmed(actorUuid, keep, sourceToken) {
    const prior = armedToggles.get(actorUuid);
    if (!prior || prior === keep) return;
    await restoreToggle(actorUuid, prior);
    if (prior.hit) await noteToGM(prior.actor, sourceToken, [`<strong>${htmlEscape(prior.item?.name ?? "A Strike activity")}</strong>: the earlier use's damage wasn't rolled, and its bonus is now off — add it by hand if that damage is still to come.`]).catch(() => null);
}
// (Its damage roll: the toggle back off once that Strike's own damage is rolled — the same weapon, token and target; any other roll leaves it.
// The actor, its weapon's: an unlinked token's sheet and its Strike the same.)
export async function toggleAfterDamage(message) {
    const context = message.flags?.pf2e?.context;
    if (context?.type !== "damage-roll") return;
    const origin = message.flags?.pf2e?.origin?.uuid ?? null;
    const actors = [origin ? fromUuidSync?.(origin)?.actor : null, message.actor, message.speaker?.actor ? game.actors?.get?.(message.speaker.actor) : null].filter(Boolean);
    const actor = actors.find((each) => armedToggles.get(each.uuid)?.hit);
    const record = actor ? armedToggles.get(actor.uuid) : null;
    if (!record?.hit) return;
    const token = uuidOf(message.token) ?? (message.speaker?.token && message.speaker?.scene ? `Scene.${message.speaker.scene}.Token.${message.speaker.token}` : null);
    const target = context.target?.token ?? null;
    if (record.hit.strike && origin && origin !== record.hit.strike) return;
    if (record.hit.token && token && token !== record.hit.token) return;
    if (record.hit.target && target && target !== record.hit.target) return;
    await restoreToggle(actor.uuid, record);
}
// (Rechecks 102–103) An encounter's turn changed, or it ended: its Strike activities from an earlier turn dropped, their toggles put back. Other
// encounters' are left alone.
export async function togglesAtTurn(combat = null, ended = false) {
    retryStaleFlags().catch(() => null);
    // (Recheck 104: hits from an encounter that ended are gone.)
    for (const [key, window] of previousWindows) {
        if (window.turn?.startsWith(combat?.id + ":") && (ended || window.turn !== turnOfCombat(combat))) previousWindows.delete(key);
    }
    if (combat && ended) for (const [actorUuid, last] of [...lastStrikes]) if (last.turn?.startsWith(`${combat.id}:`)) lastStrikes.delete(actorUuid);
    for (const [actorUuid, pending] of [...pendingActivities]) {
        if (!pending.bound || !pending.turn) continue;
        if (combat && !pending.turn.startsWith(`${combat.id}:`)) continue;
        if (!ended && sameTurn(pending.turn, pending.token)) continue;
        await retirePending(actorUuid);
    }
    // (Recheck 107: a series' damage watch from that encounter's earlier turn, or from an encounter that ended, retired.)
    if (combat && !ended) await retireOutsideWatches(combat);
    for (const watch of allWatches()) {
        if (!watch.turn || (combat && !watch.turn.startsWith(`${combat.id}:`))) continue;
        if (!ended && sameTurn(watch.turn, watch.pending.token)) continue;
        retireWatch(watch);
    }
    // (Recheck B2: Visceral Reap's bleed still unknown at the end of its turn — asked.)
    for (const [actorUuid, watch] of [...sweepWatches]) {
        if (!watch.turn || (combat && !watch.turn.startsWith(`${combat.id}:`))) continue;
        if (!ended && sameTurn(watch.turn, watch.pending.token)) continue;
        closeSweep(actorUuid);
    }
    // (Recheck B2 2: a five-Strike counter still waiting for its last damage, released with the turn or encounter it belongs to.)
    for (const [actorUuid, entry] of [...seriesCounters]) {
        const { pending } = entry;
        if (!pending.turn || (combat && !pending.turn.startsWith(`${combat.id}:`))) continue;
        if (!ended && sameTurn(pending.turn, pending.token)) continue;
        await releaseCounter(pending.item?.actor ?? (await Promise.resolve(fromUuid(actorUuid)).catch(() => null)), pending);
    }
    for (const [actorUuid, record] of [...armedToggles]) {
        if (!combat || !record.turn?.startsWith(`${combat.id}:`)) continue;
        if (!ended && record.turn === turnOfCombat(combat)) continue;
        await restoreToggle(actorUuid, record);
    }
}
// (Recheck 103) A combatant removed: its token's Strike activity in that encounter dropped, its toggle back.
export async function dropCombatant(combatant) {
    const tokenId = combatant.tokenId ?? combatant.token?.id;
    for (const [actorUuid, pending] of [...pendingActivities]) if (pending.bound && pending.turn?.startsWith(`${combatant.parent.id}:`) && (pending.token?.document ?? pending.token)?.id === tokenId) await retirePending(actorUuid);
    for (const [actorUuid, record] of [...armedToggles]) if (record.turn?.startsWith(`${combatant.parent.id}:`) && record.token?.endsWith(`Token.${tokenId}`)) await restoreToggle(actorUuid, record);
    for (const watch of allWatches()) if (watch.turn?.startsWith(`${combatant.parent.id}:`) && uuidOf(watch.pending.token)?.endsWith(`Token.${tokenId}`)) retireWatch(watch);
    // (Recheck 104: its hits in that encounter too.)
    for (const [actorUuid, last] of [...lastStrikes]) if (last.turn?.startsWith(`${combatant.parent.id}:`) && last.from?.endsWith(`Token.${tokenId}`)) lastStrikes.delete(actorUuid);
    // (Recheck B2 2: its five-Strike counter and Visceral Reap question too.)
    for (const [actorUuid, entry] of [...seriesCounters]) if (entry.pending.turn?.startsWith(`${combatant.parent.id}:`) && (entry.pending.token?.document ?? entry.pending.token)?.id === tokenId) await releaseCounter(entry.pending.item?.actor ?? (await Promise.resolve(fromUuid(actorUuid)).catch(() => null)), entry.pending);
    for (const [actorUuid, watch] of [...sweepWatches]) if (watch.turn?.startsWith(`${combatant.parent.id}:`) && (watch.pending.token?.document ?? watch.pending.token)?.id === tokenId) closeSweep(actorUuid);
}
// (Rechecks 102–103) After a reload: any toggle a Strike activity left on, back off — world actors and every scene's unlinked tokens.
export async function togglesAfterReload() {
    const actors = [...(game.actors ?? [])];
    for (const scene of game.scenes ?? []) for (const token of scene.tokens ?? []) if (!token.actorLink && token.actor) actors.push(token.actor);
    for (const actor of actors) for (const item of actor.items ?? []) {
        const flag = flagOf(item);
        if (!flag) continue;
        // (Recheck 104: a marker known to be stale — its bonus already put back — only cleared, whatever the toggle is now.)
        if (staleFlags.has(item) && staleFlags.get(item) === flag.id) { if (await setFlagRead(item, null, flag.id)) staleFlags.delete(item); continue; }
        const record = { actor, item, domain: flag.domain, option: flag.option, itemId: item.id, flagId: flag.id ?? null };
        const wasOn = toggleOn(actor, flag.domain, flag.option);
        armedToggles.set(actor.uuid, record);
        await restoreToggle(actor.uuid, record);
        // (Recheck 104: said, in case the GM had switched it on since.)
        if (wasOn && !toggleOn(actor, flag.domain, flag.option)) await noteToGM(actor, null, [`<strong>${htmlEscape(item.name)}</strong>: its bonus, left on by the module before the reload, is off again. If you had switched it on yourself, switch it back on.`]).catch(() => null);
    }
}
// (Follow-up audit A3; rechecks 105–106) A series of Strikes from one activity (For Nirmathas!, Thunderous Tail, Bloody Assault): each counted
// Strike's creature (its token and actor) and degree. A same-target series refuses a Strike at another creature (or another creature now in that
// token); a different-target one a creature already struck (by token or actor — a linked twin is the same creature). Bloody Assault's are enemies as
// PF2e has them (enemyOf); a relationship it can't tell is the GM's to confirm. A save on each hit (its DC by the degree), a save when every Strike
// hit the one creature, or Bloody Assault's bleed: automatic when PF2e's damage-taken message for each Strike — its weapon, creature and token —
// shows Hit Points or temporary Hit Points lost before the next attack; none when such a message shows nothing lost; otherwise one GM question
// naming both creatures. The two paths never both post. The series ends with its last Strike, any other attack, another of its abilities, its
// turn, or the GM's End button.
const seriesWatch = new Map();
const tokenActor = async (uuid) => { const doc = uuid ? await Promise.resolve(fromUuid(uuid)).catch(() => null) : null; return (doc?.object ?? doc)?.actor ?? null; };
async function seriesStrike(message, pending, { actor, strike, target, targetToken, context, hit }) {
    const series = pending.plan.series;
    const name = pending.item.name;
    const tries = (pending.tries ??= []);
    // (Recheck 106: any later attack closes the earlier Strikes' damage windows — before anything else, a refused one too.)
    for (const each of tries) each.open = false;
    const watching = seriesWatch.get(actor.uuid);
    if (watching?.pending === pending) await seriesDamaged(watching);
    // (Recheck 117: an earlier use's damage windows close at this series' first attack too, as at any other attack — its question asked, its
    // watch kept until it's resolved.)
    // (Recheck 118: not waited on — this Strike is recorded now, whatever the GM answers about the earlier one.)
    else if (watching) { for (const each of watching.pending.tries ?? []) each.open = false; seriesDamaged(watching).catch((error) => console.warn(`${MODULE_ID} | an earlier series' damage`, error)); }
    const victim = uuidOf(targetToken ?? target);
    const victimActor = target?.actor?.uuid ?? null;
    if (pending.plan.damageStrike && (victim !== pending.boundTarget || victimActor !== pending.boundActor)) {
        ui.notifications.warn(name + ": only the chosen creature counts.");
        return;
    }
    if (series.target === "same" && tries.length && (victim !== tries[0].victim || victimActor !== tries[0].actor)) { ui.notifications?.warn?.(`${name}: its Strikes are all against ${tries[0].name} — this Strike at ${target?.name ?? "no target"} isn't one of them.`); return; }
    // (Follow-up audit B1, Hammer and Flail: one Strike with each weapon it names.)
    const slot = series.eachStrike ? strikeSlot(series.strikes ?? [], strike) : null;
    if (series.eachStrike && tries.some((each) => each.slot === slot)) { ui.notifications?.warn?.(`${name}: one Strike with each of its ${(series.strikes ?? []).join(" and ")} — its ${strike?.name ?? "Strike"} was already made.`); return; }
    if (series.target === "different" && victim && tries.some((each) => each.victim === victim || (victimActor && each.actor === victimActor))) { ui.notifications?.warn?.(`${name}: each Strike is against a different creature — ${target.name} was already struck, so this Strike isn't one of them.`); return; }
    const sourceToken = message.token ?? pending.token ?? null;
    // (Bloody Assault: "each against a different opponent" — PF2e's enemies; neutral or a friend isn't; nothing to tell by, the GM confirms.)
    if (series.bothDamaged && target?.actor) {
        const a = (sourceToken?.document ?? sourceToken)?.actor ?? actor;
        // (Alliances first — PF2e always has one; without them, dispositions that take sides; a neutral one with no alliance to go by is asked.)
        const sideOf = (token) => Math.sign(Number((token?.document ?? token)?.disposition) || 0);
        const known = (a?.alliance !== undefined && target.actor.alliance !== undefined) || (sideOf(sourceToken) !== 0 && sideOf(targetToken ?? target) !== 0);
        if (known && !enemyOf({ actor: a, document: sourceToken?.document ?? sourceToken }, target)) { ui.notifications?.warn?.(`${name}: ${target.name} isn't an opponent of ${actor.name}, so this Strike isn't one of them.`); return; }
        if (!known && !(await gmConfirms(name, `Is ${htmlEscape(target.name)} an opponent of ${htmlEscape(actor.name)}?`))) return;
    }
    tries.push({ victim, actor: victimActor, name: target?.name ?? null, target, targetToken, outcome: context.outcome, hit: Boolean(hit && target?.actor), strike: strike?.uuid ?? null, open: true, dealt: null, ...(slot != null ? { slot } : {}) });
    const last = tries.length >= series.count;
    const entry = tries.at(-1);
    const rider = (plan) => ({ plan, item: pending.item, sourceActor: actor, sourceToken, tokens: [entry.target], rider: { strikeName: strike?.name ?? "its Strike", cost: "activity" } });
    if (last) {
        pendingActivities.delete(actor.uuid);
        // (Recheck B2, Blade Barrage's forceful: on through the last Strike's damage when it hits — put back after that damage roll, as a single
        // Strike's; a last miss puts it back now.)
        if (pending.toggle) {
            if (hit && armedToggles.get(actor.uuid) === pending.toggle) pending.toggle.hit = { strike: strike?.uuid ?? null, token: uuidOf(message.token), target: context.target?.token ?? null };
            else await restoreToggle(actor.uuid, pending.toggle);
        }
    }
    // (Follow-up audit B2, Blade Barrage: its linked Effect's counter at the hits before this Strike — the bonus for each successful Strike, on
    // the Strikes after it.)
    if (series.hitCounter) {
        await raiseHitCounter(actor, pending, tries.slice(0, -1).filter((each) => each.hit).length, name);
        // (Recheck B2: kept through the last Strike's damage on a hit; a last miss releases it now.)
        if (last) {
            const counter = seriesCounters.get(actor.uuid);
            if (hit && counter?.pending === pending) counter.release = { strike: strike?.uuid ?? null, token: uuidOf(message.token), target: context.target?.token ?? null };
            else await releaseCounter(actor, pending);
        }
    }
    if (series.sweep) await sweepStrike(message, pending, { actor, sourceToken, strike, entry });
    const save = series.perHit?.[context.outcome];
    if (save && entry.hit && (await sameCreature(entry))) await postCard(rider(save));
    if (series.bothHit && last && tries.every((each) => each.hit) && tries.every((each) => each.victim === victim && each.actor === victimActor) && (await sameCreature(entry))) await postCard(rider(series.bothHit));
    // (Follow-up audit B1: a save for each creature struck, when the series is done — its last Strike, End, or another attack.)
    if (series.perVictim) {
        if (series.perVictim.gate === "damaged") watchFor(pending, actor, sourceToken);
        if (last) await finishSeries(pending, actor, sourceToken);
        return;
    }
    if (series.bothDamaged) {
        if (!tries.every((each) => each.hit)) { seriesWatch.delete(actor.uuid); return; }
        await seriesDamaged(watchFor(pending, actor, sourceToken));
    }
}
// (Recheck 107: a watch holds only within its use's encounter turn and 10 minutes, and until retired — checked before the question, after it and
// before the card.)
// (Recheck 108: sameTurn as it is — a use out of an encounter isn't valid once its creature's encounter has started.)
const watchValid = (watch) => !watch.retired && Date.now() - (watch.pending.at ?? watch.at) <= ACTIVITY_WAIT && sameTurn(watch.turn, watch.pending.token);
function retireWatch(watch) {
    watch.retired = true;
    // (Recheck 118: a retired watch isn't reached by retirement any more.)
    askingWatches.delete(watch);
    if (seriesWatch.get(watch.actor.uuid) === watch) seriesWatch.delete(watch.actor.uuid);
}
// (Recheck 109: a use from outside any encounter, retired for good once its creature is in a started one — this one — open GM questions too;
// another creature's encounter leaves it alone.)
// (Recheck 110: its pending series too — the use itself, not only its damage watch; a new use after the encounter is its own.)
export async function retireOutsideWatches(combat) {
    if (!combat?.started) return;
    for (const watch of allWatches()) if (!watch.turn && inCombat(combat, watch.pending.token)) retireWatch(watch);
    // (Recheck 111: by identity — a newer use made while an earlier retirement awaited stays.)
    for (const [actorUuid, pending] of [...pendingActivities]) if (pending.plan?.series && !pending.turn && inCombat(combat, pending.token) && pendingActivities.get(actorUuid) === pending) await retirePending(actorUuid);
}
// (Recheck 108: watches whose GM question is open — still reached by the turn, removal and encounter-end retirement until their final check.)
const askingWatches = new Set();
const allWatches = () => [...new Set([...seriesWatch.values(), ...askingWatches])];
// (Its token still holds the creature it struck.)
async function sameCreature(entry) {
    if (!entry.victim) return true;
    const now = await tokenActor(entry.victim);
    if (now?.uuid === entry.actor) return true;
    ui.notifications?.warn?.(`${entry.name ?? "The creature struck"} isn't in its token any more (or the token now holds another creature) — nothing posted for it.`);
    return false;
}
// (The active GM's answer to a yes-or-no question; no dialog to ask with, no.)
async function gmConfirms(title, question) {
    // (Called on DialogV2 itself: its confirm uses this.)
    const Dialog = globalThis.foundry?.applications?.api?.DialogV2;
    if (typeof Dialog?.confirm !== "function") return false;
    return Boolean(await Promise.resolve(Dialog.confirm({ window: { title }, content: `<p>${question}</p>`, rejectClose: false })).catch(() => false));
}
// (Recheck 105: a finished series' damage windows close at the creature's next attack.)
function seriesAfterAttack(actor) {
    const watch = seriesWatch.get(actor.uuid);
    if (!watch) return;
    for (const each of watch.pending.tries ?? []) each.open = false;
    seriesDamaged(watch).catch((error) => console.warn(`${MODULE_ID} | a series' damage`, error));
}
// (PF2e's damage-taken message: its origin the Strike's weapon, its speaker the creature's token, its appliedDamage the creature — or null when
// nothing was applied. Evidence only when weapon and token are both there and match.)
export async function seriesAfterDamage(message) {
    if (message.flags?.pf2e?.context?.type !== "damage-taken") return;
    const applied = message.flags.pf2e.appliedDamage ?? null;
    if (applied?.isHealing) return;
    const origin = message.flags.pf2e.origin?.uuid ?? null;
    const speaker = message.speaker?.token && message.speaker?.scene ? `Scene.${message.speaker.scene}.Token.${message.speaker.token}` : uuidOf(message.token);
    if (!origin) return;
    const lost = Boolean(applied && (applied.updates ?? []).some((entry) => /^system\.attributes\.hp\.(?:value|temp)$/.test(entry.path) && Number(entry.value) > 0));
    if (speaker && applied?.uuid) for (const window of previousWindows.values()) {
        if (window.origin === origin && window.target === speaker && !window.damage && (!window.victim || window.victim === applied.uuid))
            window.damage = { actor: applied.uuid, lost };
    }
    for (const watch of [...seriesWatch.values()]) {
        if (!watchValid(watch)) { retireWatch(watch); continue; }
        // (Recheck 107: that Strike's weapon on that creature, but no token to tell it by — never proof; its window closed, so the GM is asked.)
        if (!speaker) {
            const unclear = applied ? (watch.pending.tries ?? []).find((each) => each.open && each.hit && each.dealt === null && each.strike === origin && applied.uuid === each.actor) : null;
            if (!unclear) continue;
            unclear.open = false;
            await seriesDamaged(watch);
            continue;
        }
        const struck = (watch.pending.tries ?? []).find((each) => each.open && each.hit && each.dealt === null && each.strike === origin && speaker === each.victim && (!applied || applied.uuid === each.actor));
        if (!struck) continue;
        struck.dealt = lost;
        struck.open = false;
        await seriesDamaged(watch);
    }
    // (Recheck B2: Visceral Reap's first creature damaged — after the series watches, which run as before.)
    if (hasDarkWindow()) await darkDamage(origin,speaker,applied,lost,compile,postCard);
    if (sweepWatches.size) await sweepAfterDamage(origin, speaker, applied, lost);
}
// (Every Strike's damage known: all dealt, the card; any not, nothing. A window closed with nothing known: the GM's one question, once.)
async function seriesDamaged(watch) {
    const { pending } = watch;
    const tries = pending.tries ?? [];
    if (pending.plan.series.perVictim) return victimsDamaged(watch);
    if (tries.length < pending.plan.series.count || watch.done) return;
    if (!watchValid(watch)) { watch.done = true; retireWatch(watch); return; }
    if (tries.some((each) => each.dealt === false)) { watch.done = true; retireWatch(watch); return; }
    const unknown = tries.filter((each) => each.dealt === null);
    if (unknown.some((each) => each.open)) return;
    watch.done = true;
    askingWatches.add(watch);
    try { await resolveSeries(watch, unknown.length > 0); } finally { askingWatches.delete(watch); retireWatch(watch); }
}
async function resolveSeries(watch, ask) {
    const { pending } = watch;
    const tries = pending.tries ?? [];
    if (ask) {
        const names = tries.map((each) => htmlEscape(each.name ?? "a creature")).join(" and ");
        const yes = await gmConfirms(pending.item.name, `Did both of these Strikes by ${htmlEscape((watch.sourceToken?.document ?? watch.sourceToken)?.name ?? watch.actor.name)} — at ${names} — deal damage after resistances (Hit Points or temporary Hit Points)?`);
        if (!yes) return;
    }
    for (const each of tries) if (!(await sameCreature(each))) return;
    // (Its turn, encounter or time may have passed while the GM answered.)
    if (!watchValid(watch)) { retireWatch(watch); return; }
    await postCard({ plan: pending.plan.series.bothDamaged, item: pending.item, sourceActor: watch.actor, sourceToken: watch.sourceToken, tokens: tries.map((each) => each.target), rider: { strikeName: "its Strikes", cost: "activity" } });
}
// (Follow-up audit B1) A series done: each creature struck, once — its save card when one of its Strikes hit (Vinn's: only when both Strikes
// were at it), or hit and dealt damage (the damage-taken evidence, else the GM's one question for that creature).
// (Recheck 117: each creature's own state — open, asking, finished; the watch retired only when every creature is finished; the use's time and
// turn checked at End and again after each lookup or answer; a card that can't be made doesn't stop the others, and the GM is told which save
// is still to roll.)
const victimKey = (entry) => `${entry?.victim ?? ""}|${entry?.actor ?? ""}`;
const seriesValid = (pending) => Date.now() - (pending.at ?? 0) <= ACTIVITY_WAIT && sameTurn(pending.turn ?? null, pending.token);
function watchFor(pending, actor, sourceToken) {
    const current = seriesWatch.get(actor.uuid);
    if (current?.pending === pending) return current;
    const watch = { pending, actor, sourceToken, turn: pending.turn ?? null, at: Date.now() };
    seriesWatch.set(actor.uuid, watch);
    return watch;
}
async function finishSeries(pending, actor, sourceToken) {
    if (pending.finished || !actor) return;
    pending.finished = true;
    if (pendingActivities.get(actor.uuid) === pending) await retirePending(actor.uuid);
    if (!seriesValid(pending)) {
        const watch = seriesWatch.get(actor.uuid);
        if (watch?.pending === pending) { watch.done = true; retireWatch(watch); }
        if ((pending.tries ?? []).some((each) => each.hit)) await noteToGM(actor, sourceToken, [`<strong>${htmlEscape(pending.item.name)}</strong>: its turn or its time had passed when it ended, so no saves were posted.`]).catch(() => null);
        return;
    }
    if (pending.plan.series.perVictim.gate === "damaged") {
        const watch = seriesWatch.get(actor.uuid);
        if (watch?.pending === pending) await victimsDamaged(watch);
        return;
    }
    const missed = [];
    for (const group of victimGroups(pending)) if (!(await postVictim(pending, actor, sourceToken, group))) missed.push(group);
    await tellMissed(pending, actor, sourceToken, missed);
}
// (Follow-up audit B2, Visceral Reap: its one attack roll against the AC of each other foe targeted when it was used, in its reach — each hit
// told to the GM to apply the same damage roll to. Recheck B2: the Strike's own creature must pass the same foe, scene, level and reach checks;
// the bleed card waits for the damage — the first eligible creature PF2e's damage-taken message shows losing Hit Points gets it; a creature
// shown losing nothing is skipped; anything unclear, or no damage shown by its next attack or turn's end, is the GM's choice, or none.)
const sweepWatches = new Map();
async function sweepStrike(message, pending, { actor, sourceToken, strike, entry }) {
    // (Recheck B2 2: an earlier window closed at once — its question runs on its own; this one registered before any chat waits.)
    closeSweep(actor.uuid);
    const { sweep } = pending.plan.series;
    const name = pending.item.name;
    const roll = message.rolls?.[0];
    const total = Number(roll?.total);
    const natural = Number(roll?.dice?.[0]?.total ?? roll?.terms?.[0]?.total);
    const from = sourceToken?.document ?? sourceToken;
    const grid = from?.parent ? gridOf(from.parent) : null;
    const reach = Math.max(5, ...((strike?.system?.traits?.value ?? []).map((trait) => Number(/^reach-(\d+)$/.exec(trait)?.[1])).filter(Number.isFinite)));
    const refusal = (token) => {
        const to = token?.document ?? token;
        const label = htmlEscape(token?.name ?? to?.name ?? "a creature");
        if (!enemyOf({ actor, document: from }, token)) return `${label} isn't a foe of it — not one of them.`;
        if (!grid || to?.parent !== from.parent || !sameLevel(from, to) || distanceFeet(box(from, grid.size), box(to, grid.size), grid) > reach) return `${label} isn't within its reach (${reach} feet) — not one of them.`;
        return null;
    };
    const seen = new Set([entry.victim, entry.actor].filter(Boolean));
    const lines = [];
    const hits = [];
    const primary = entry.targetToken ?? entry.target;
    if (entry.hit && primary) {
        const refused = refusal(primary);
        if (refused) lines.push(refused);
        else hits.push(entry);
    }
    let others = 0;
    for (const token of pending.useTargets ?? []) {
        const to = token?.document ?? token;
        const other = token?.actor ?? to?.actor;
        if (!other || seen.has(to?.uuid) || seen.has(other.uuid)) continue;
        seen.add(to?.uuid);
        if (others >= sweep.foes - 1) break;
        others++;
        const label = htmlEscape(token.name ?? to.name ?? "a creature");
        const refused = refusal(token);
        if (refused) { lines.push(refused); continue; }
        const ac = Number(other.system?.attributes?.ac?.value);
        if (!Number.isFinite(total) || !Number.isFinite(ac)) { lines.push(`${label}: compare its attack roll to its AC by hand.`); continue; }
        const degree = degreeFrom(total, Number.isFinite(natural) ? natural : null, ac);
        const hit = degree === "success" || degree === "criticalSuccess";
        lines.push(`${label}: ${total} against AC ${ac} — ${degree === "criticalSuccess" ? "a critical hit: apply the same damage roll to it, doubled" : hit ? "a hit: apply the same damage roll to it" : degree === "criticalFailure" ? "a critical miss" : "a miss"}.`);
        if (hit) hits.push({ target: token, victim: to.uuid, actor: other.uuid, name: token.name ?? to.name });
    }
    if (!others) lines.push(`no other foe targeted when it was used — compare its attack roll to ${sweep.foes > 2 ? "the others'" : "another foe's"} AC by hand.`);
    if (hits.length) lines.push(`Its ${htmlEscape(pending.item.name)} bleed goes to the first of them its damage reaches — read from PF2e's damage messages; if that can't be told, you'll be asked.`);
    if (hits.length) sweepWatches.set(actor.uuid, { pending, actor, sourceToken, strike: entry.strike, strikeName: strike?.name ?? "its Strike", hits: hits.map((each) => ({ ...each, zero: false })), done: false, turn: pending.turn ?? null, at: pending.at });
    await noteToGM(actor, sourceToken, [`<strong>${htmlEscape(name)}</strong>, its one attack roll: ${lines.join(" ")}`]).catch(() => null);
}
const dropSweep = (watch) => { watch.done = true; if (sweepWatches.get(watch.actor.uuid) === watch) sweepWatches.delete(watch.actor.uuid); };
async function sweepAfterDamage(origin, speaker, applied, lost) {
    // (Recheck B2 2: a message without its damage data says nothing; automatic evidence needs the creature's own actor.)
    if (!applied) return;
    for (const watch of [...sweepWatches.values()]) {
        if (watch.done || watch.strike !== origin) continue;
        const candidates = watch.hits.filter((each) => !each.zero);
        if (!speaker) {
            if (candidates.some((each) => each.actor === applied.uuid)) askSweep(watch).catch(() => null);
            continue;
        }
        const struck = candidates.find((each) => each.victim === speaker && applied.uuid === each.actor);
        if (!struck) continue;
        if (!lost) { struck.zero = true; if (watch.hits.every((each) => each.zero)) dropSweep(watch); continue; }
        dropSweep(watch);
        await postSweep(watch, struck);
    }
}
// (Its next attack, the end of its turn, its next use or the GM's End: what's still unknown is asked, once — not waited on; a late answer
// only ever posts for its own use.)
function closeSweep(actorUuid) {
    const watch = sweepWatches.get(actorUuid);
    if (!watch || watch.done) return Promise.resolve();
    return askSweep(watch).catch(() => null);
}
async function askSweep(watch) {
    if (watch.done) return;
    dropSweep(watch);
    const name = htmlEscape(watch.pending.item.name);
    for (const each of watch.hits.filter((entry) => !entry.zero)) {
        if (await gmConfirms(watch.pending.item.name, `Was ${htmlEscape(each.name ?? "this creature")} the first creature ${name} damaged (Hit Points or temporary Hit Points lost after resistances)? Answer no for each until the first one; no to all, and none takes its bleed.`)) return postSweep(watch, each);
    }
}
async function postSweep(watch, struck) {
    if (!(await sameCreature(struck))) return;
    await postCard({ plan: watch.pending.plan.series.sweep.firstDamaged, item: watch.pending.item, sourceActor: watch.actor, sourceToken: watch.sourceToken, tokens: [struck.target], rider: { strikeName: watch.strikeName, cost: "activity" } });
}
// (Follow-up audit B2, Blade Barrage's Effect, the hits before each Strike on its counter. Recheck B2: one writer per creature; the module's own
// Effect for this use only (its flag), an earlier use's removed, a GM's own left alone; each write read back, a failure told with the bonus to add
// by hand; removed after the last Strike's damage, a last miss, another attack, End or the turn's end.)
const seriesCounters = new Map();
const counterSource = (effect) => effect?._stats?.compendiumSource ?? effect?.sourceId ?? effect?.flags?.core?.sourceId ?? null;
const effectsOf = (actor) => [...(actor.itemTypes?.effect ?? actor.items?.filter?.((each) => each.type === "effect") ?? [])];
function raiseHitCounter(actor, pending, count, name) {
    const uuid = pending.plan.series.hitCounter;
    const byHand = `${name}: its Effect couldn't be set to ${count} — +${2 * count} circumstance damage on this Strike by hand.`;
    return serially(`aar-counter:${actor.uuid}`, async () => {
        try {
            for (const stale of effectsOf(actor).filter((each) => counterSource(each) === uuid && each.flags?.[MODULE_ID]?.hitCounter && each.flags[MODULE_ID].hitCounter.at !== pending.at)) await (async () => stale.delete())().catch(() => null);
            if (effectsOf(actor).some((each) => counterSource(each) === uuid && !each.flags?.[MODULE_ID]?.hitCounter)) {
                if (count) ui.notifications?.warn?.(`${name}: ${actor.name} already has an Effect: Blade Barrage the module didn't place — it's left as it is; its counter should be ${count} for this Strike (+${2 * count} damage).`);
                return;
            }
            seriesCounters.set(actor.uuid, seriesCounters.get(actor.uuid)?.pending === pending ? seriesCounters.get(actor.uuid) : { pending, release: null });
            if (!count) return;
            const read = () => effectsOf(actor).find((each) => counterSource(each) === uuid && each.flags?.[MODULE_ID]?.hitCounter?.at === pending.at);
            const own = read();
            if (own) {
                if (Number(own.system?.badge?.value) !== count) await (async () => own.update({ "system.badge.value": count }))().catch(() => null);
                if (Number(read()?.system?.badge?.value) !== count) ui.notifications?.warn?.(byHand);
                return;
            }
            const effect = await Promise.resolve(fromUuid(uuid)).catch(() => null);
            if (!effect) throw new Error("its Effect wasn't found");
            const data = effect.toObject();
            data.system = { ...data.system, badge: { ...(data.system?.badge ?? { type: "counter" }), value: count } };
            data._stats = { ...(data._stats ?? {}), compendiumSource: uuid };
            data.flags = { ...(data.flags ?? {}), [MODULE_ID]: { ...(data.flags?.[MODULE_ID] ?? {}), hitCounter: { at: pending.at } } };
            await (async () => actor.createEmbeddedDocuments("Item", [data]))().catch(() => null);
            if (Number(read()?.system?.badge?.value) !== count) ui.notifications?.warn?.(byHand);
        } catch (error) {
            console.warn(`${MODULE_ID} | ${name}: its Effect`, error);
            ui.notifications?.warn?.(byHand);
        }
    });
}
function releaseCounter(actor, pending) {
    if (!actor || !pending?.plan?.series?.hitCounter) return Promise.resolve();
    const uuid = pending.plan.series.hitCounter;
    return serially(`aar-counter:${actor.uuid}`, async () => {
        if (seriesCounters.get(actor.uuid)?.pending === pending) seriesCounters.delete(actor.uuid);
        for (const own of effectsOf(actor).filter((each) => counterSource(each) === uuid && each.flags?.[MODULE_ID]?.hitCounter?.at === pending.at)) {
            await (async () => own.delete())().catch(() => null);
            if (effectsOf(actor).some((each) => each === own || (own.id && each.id === own.id))) ui.notifications?.warn?.(`${pending.item.name}: its Effect couldn't be removed from ${actor.name} — remove it from the sheet.`);
        }
    });
}
// (The last Strike's damage roll releases the counter. Recheck B2 interim: only on positive evidence — the roll is that creature's (its weapon's
// actor, the message's actor or speaker) and from that Strike's weapon; its token and target, when both sides have them, must match too.)
export async function counterAfterDamage(message) {
    if (message.flags?.pf2e?.context?.type !== "damage-roll") return;
    const origin = message.flags?.pf2e?.origin?.uuid ?? null;
    if (!origin) return;
    const token = uuidOf(message.token) ?? (message.speaker?.token && message.speaker?.scene ? `Scene.${message.speaker.scene}.Token.${message.speaker.token}` : null);
    const target = message.flags.pf2e.context.target?.token ?? null;
    const actors = new Set([fromUuidSync?.(origin)?.actor?.uuid, message.actor?.uuid, message.speaker?.actor ? game.actors?.get?.(message.speaker.actor)?.uuid : null].filter(Boolean));
    for (const [actorUuid, entry] of [...seriesCounters]) {
        const release = entry.release;
        if (!release?.strike || release.strike !== origin) continue;
        if (actors.size && !actors.has(actorUuid)) continue;
        if (release.token && token && token !== release.token) continue;
        if (release.target && target && target !== release.target) continue;
        await releaseCounter(entry.pending.actor ?? entry.pending.item?.actor ?? (await Promise.resolve(fromUuid(actorUuid)).catch(() => null)), entry.pending);
    }
}
function victimGroups(pending) {
    const groups = new Map();
    for (const each of pending.tries ?? []) groups.set(victimKey(each), [...(groups.get(victimKey(each)) ?? []), each]);
    const rule = pending.plan.series.perVictim;
    const all = pending.tries ?? [];
    // (Vinn's: "when Vinn targets the same creature with both Strikes" — every Strike of the series at that one creature.)
    // (Follow-up audit B2, Blade Barrage: "hit with at least two of these Strikes".)
    return [...groups.values()].filter((group) => group.filter((each) => each.hit).length >= (rule.minHits ?? 1) && (!rule.sameTarget || (group.length >= 2 && group.length === all.length)));
}
// (True when its card was posted or nothing was due — the creature gone from its token, the use expired; false when the card couldn't be made.)
async function postVictim(pending, actor, sourceToken, group, watch = null) {
    const entry = group.find((each) => each.hit);
    if (!entry || !(await sameCreature(entry))) return true;
    // (Recheck 118: its watch as it is after the lookup — retired meanwhile (an encounter started), nothing.)
    if (!seriesValid(pending) || (watch && !watchValid(watch))) return true;
    try {
        const kind = pending.plan.damageStrike;
        if (kind === "harvest" && (!harvestEligible(entry.target.actor) || toggleOn(actor, "all", "harvest-flesh"))) {
            await noteToGM(actor, sourceToken, ["Harvest Flesh skipped. Check the target traits and sheet switch before adding bleed."]);
            return true;
        }
        if (kind === "fracture" || kind === "bomb") {
            if (!await gmConfirms(pending.item.name, kind === "fracture" ? "Does the creature have a skeleton?" : "Did the direct hit deal damage beyond splash?")) return true;
            if (!await sameCreature(entry) || !seriesValid(pending) || (watch && !watchValid(watch))) return true;
        }
        const riderPlan = pending.plan.series.perVictim.plan;
        const made = await postCard({ plan: kind === "bomb" ? scopedBomb(riderPlan, actor) : riderPlan, item: pending.item, sourceActor: actor, sourceToken, tokens: [entry.target], rider: { strikeName: group.length > 1 ? "its Strikes" : "its Strike", cost: "activity" } });
        return Boolean(made);
    } catch (error) {
        console.warn(`${MODULE_ID} | ${pending.item.name}: a save card`, error);
        return false;
    }
}
async function tellMissed(pending, actor, sourceToken, groups) {
    if (!groups.length) return;
    const check = pending.plan.series.perVictim.plan.resolution?.check;
    const byHand = { wicked: "3d6 persistent bleed and doomed 1", harvest: "1d6 persistent bleed" }[pending.plan.damageStrike];
    if (byHand) return noteToGM(actor, sourceToken, [htmlEscape(pending.item.name) + ": the card failed. Apply " + byHand + " by hand."]);
    const what = check?.against?.value ? `a DC ${check.against.value} ${String(check.statistic ?? "").replace(/^\w/, (letter) => letter.toUpperCase())} save` : "its save";
    await noteToGM(actor, sourceToken, [`<strong>${htmlEscape(pending.item.name)}</strong>: its card for ${groups.map((group) => htmlEscape(group[0].name ?? "a creature")).join(", ")} couldn't be posted — roll ${what} by hand.`]).catch(() => null);
}
// (Damage gate: a creature with a hit that dealt damage gets its card; with every hit shown dealing none, nothing; with any still unknown once
// its windows have closed, one GM question for that creature.)
async function victimsDamaged(watch) {
    const { pending } = watch;
    if (!pending.finished || watch.done) return;
    if (!watchValid(watch)) { watch.done = true; retireWatch(watch); return; }
    const finished = (watch.finished ??= new Set());
    const asking = (watch.asking ??= new Set());
    const groups = victimGroups(pending);
    const missed = [];
    for (const group of groups) {
        const key = victimKey(group[0]);
        if (finished.has(key) || asking.has(key)) continue;
        const hits = group.filter((each) => each.hit);
        if (hits.some((each) => each.dealt === true)) {
            // (Recheck 119: its automatic lookup reachable by retirement too, as a question is.)
            asking.add(key);
            askingWatches.add(watch);
            try { if (!(await postVictim(pending, watch.actor, watch.sourceToken, group, watch))) missed.push(group); } finally { asking.delete(key); finished.add(key); if (!asking.size) askingWatches.delete(watch); }
            continue;
        }
        if (hits.every((each) => each.dealt === false)) { finished.add(key); continue; }
        if (hits.some((each) => each.open && each.dealt === null)) continue;
        asking.add(key);
        askingWatches.add(watch);
        try {
            const yes = await gmConfirms(pending.item.name, `Did ${htmlEscape((watch.sourceToken?.document ?? watch.sourceToken)?.name ?? watch.actor.name)}'s ${hits.length > 1 ? "Strikes" : "Strike"} at ${htmlEscape(group[0].name ?? "a creature")} deal damage after resistances (Hit Points or temporary Hit Points lost)?`);
            if (yes && watchValid(watch) && !(await postVictim(pending, watch.actor, watch.sourceToken, group, watch))) missed.push(group);
        } finally {
            asking.delete(key);
            finished.add(key);
            if (!asking.size) askingWatches.delete(watch);
        }
    }
    await tellMissed(pending, watch.actor, watch.sourceToken, missed);
    if (!asking.size && groups.every((group) => finished.has(victimKey(group[0])))) { watch.done = true; retireWatch(watch); }
}
// (Recheck 106: the GM's End button for a series still open — "up to three".)
export async function endSeries(actorUuid, at) {
    const pending = pendingActivities.get(actorUuid);
    if (!pending?.plan?.series || (at && pending.at !== at)) return false;
    await retirePending(actorUuid);
    if (pending.plan.series.perVictim) { for (const each of pending.tries ?? []) each.open = false; await finishSeries(pending, pending.actor ?? (await Promise.resolve(fromUuid(actorUuid)).catch(() => null)), pending.token ?? null); return true; }
    const watch = seriesWatch.get(actorUuid);
    if (watch?.pending === pending) { for (const each of pending.tries ?? []) each.open = false; await seriesDamaged(watch); }
    return true;
}
async function seriesEndNote(item, sourceToken, at) {
    const gms = (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id);
    await Promise.resolve(ChatMessage.create({ content: `<p><strong>${htmlEscape(item.name)}</strong>: its Strikes are counted until its last one, another attack, another of its abilities or the end of its turn.</p><p><button type="button" data-aar-series-end>End ${htmlEscape(item.name)}</button></p>`, speaker: { alias: "GM" }, whisper: gms, flags: { [MODULE_ID]: { seriesEnd: { actorUuid: item.actor.uuid, at } } } })).catch(() => null);
}
function wireSeriesEnd(message, html) {
    const flag = message.flags?.[MODULE_ID]?.seriesEnd;
    if (!flag) return;
    for (const button of html.querySelectorAll?.("[data-aar-series-end]") ?? []) {
        if (button.dataset.wired) continue;
        button.dataset.wired = "1";
        button.addEventListener("click", async () => {
            if (!game.user.isGM) return ui.notifications.warn("The GM ends this.");
            if (!isActiveGM()) return ui.notifications.warn("The active GM's client keeps this series — end it there.");
            const ended = await endSeries(flag.actorUuid, flag.at);
            ui.notifications.info?.(ended ? "Ended." : "It had already ended.");
        });
    }
}
// A poisoned weapon's poison (batch 41), until its next weapon Strike that hits.
const pendingPoisons = new Map();
// (Astra's C4 review: a before-the-Strike use being posted, and the parts a cut-short use already posted.)
const atUseBusy = new Set();
const atUseUsed = new Map();
const atUseTags = [];
// (Recheck 12: Heat Beam's uses this round, from the cards in chat.)
function usesThisRound(key, combat) {
    let used = 0;
    for (const message of game.messages?.values?.() ?? []) {
        const count = message?.flags?.[MODULE_ID]?.card?.plan?.useCount;
        if (count?.key === key && count.combatId === combat.id && count.round === combat.round) used += 1;
    }
    return used;
}
// (Recheck 12, Heat Beam: "targets a living creature within 30 feet" — exactly one, living, on its scene and Level within the reach.)
function recipientRefusal(plan, name, source, tokens) {
    const rule = plan?.recipient;
    if (!rule) return null;
    const list = [...new Map([...(tokens ?? [])].filter(Boolean).map((token) => [(token.document ?? token).uuid ?? token.id, token])).values()];
    // (Recheck 58: a count with no distance — Raptor Jaw Disarm's one creature — checks no range.)
    const what = `${rule.living ? "a living creature" : "a creature"}${rule.within != null ? ` within ${rule.within} feet` : ""}`;
    // (Recheck 112, Call to Halt: "each creature it chooses within 30 feet" — any number, at least one, each in range.)
    if (rule.count == null ? !list.length : list.length !== rule.count) return rule.count == null ? `${name}: target at least one — each ${what.replace(/^an? /, "")}.` : `${name}: target exactly ${rule.count === 1 ? "one" : rule.count} — ${what}.`;
    const from = source?.document ?? source;
    const grid = from?.parent ? gridOf(from.parent) : null;
    for (const token of list) {
        if (plan.sharedAction === "deck" && ((token.document ?? token).parent?.id !== from?.parent?.id || !sameLevel(from,token.document ?? token)))
            return "Target only foes on the same deck.";
        const to = token.document ?? token;
        const actor = token.actor ?? to.actor;
        // (Recheck 13: a creature — not a hazard or an object — and not dead.)
        if (!actor || (typeof actor.isOfType === "function" && !actor.isOfType("creature"))) return `${name}: ${token.name ?? to.name ?? "that"} isn't a creature.`;
        const hp = actor.system?.attributes?.hp;
        // (Recheck 14: PF2e's own isDead where it says — a dying or unconscious creature at 0 Hit Points is still alive; only without it, 0 Hit
        // Points and neither dying nor unconscious.)
        const dead = typeof actor.isDead === "boolean" ? actor.isDead : Number(hp?.max) > 0 && Number(hp?.value) <= 0 && !["dying", "unconscious"].some((slug) => actor.hasCondition?.(slug));
        // (Follow-up audit, Death and Summon: Wake the Dead takes only the dead; Steal Soul the dying or the dead.)
        if (dead && rule.dead !== "only" && rule.dead !== "allow") return `${name}: ${token.name ?? to.name} is dead.`;
        if (!dead && rule.dead === "only") return `${name}: ${token.name ?? to.name} isn't dead.`;
        const mode = actor?.modeOfBeing;
        const traits = actor?.system?.traits?.value ?? [];
        if (rule.living && (mode ? mode !== "living" : traits.some((trait) => ["undead", "construct"].includes(trait)))) return `${name}: ${token.name ?? to.name} isn't a living creature.`;
        // (Astra's C4 review, Nauseating Glyphs: "any adjacent creature" — itself only when nothing is beside it.)
        if (plan.adjacentElseSelf && from && to.id === from.id && tokensAround(from, 5, { hidden: true }).length) return `${name}: a creature is beside it — its glare goes on one of them, not on itself.`;
        // (Position family, Solidify Mist: "a single Medium or smaller creature" — a known bigger one refused.)
        // (Follow-up audit C2, Whispers of Superiority: "a non-frightened target" — one that has the condition refused.)
        if (rule.without && (actor.hasCondition?.(rule.without) || (actor.conditions?.active ?? []).some((condition) => condition?.slug === rule.without))) return `${name}: ${token.name ?? to.name} is ${rule.without}.`;
        // (Astra's C3 review, Dirty Trick: "adjacent to an enemy" — its foe, by PF2e's own sides.)
        if (rule.enemy && from && !enemyOf(from, to)) return `${name}: ${token.name ?? to.name} isn't an enemy of it.`;
        if (rule.maxSize && !fitsSize(actor.system?.traits?.size?.value, rule.maxSize)) return `${name}: ${token.name ?? to.name} is bigger than ${rule.maxSize}.`;
        if (rule.within != null && (!grid || (to.parent !== from.parent && to.parent?.id !== from.parent?.id) || !sameLevel(from, to) || distanceFeet(box(from, grid.size), box(to, grid.size), grid) > rule.within)) return `${name}: ${token.name ?? to.name} isn't ${what.replace(/^an? (living )?creature /, "")} of ${source?.name ?? "it"}, on its Level.`;
    }
    return null;
}
// (Saves audit pilot, Lizard Frill: armed until the start of its next turn — the first creature its named Strike hits gets the save card.)
const pendingNextHit = new Map();
// (Recheck 10: in an encounter, gone when its own turn starts again or the encounter changes or ends — the turn hook below; the minute's
// timeout only for one armed outside an encounter.)
function nextHitLapsed(armed) {
    const combat = game.combat?.started ? game.combat : null;
    if (armed.combat) {
        if (!combat || combat.id !== armed.combat.id) return true;
        // (Also read from the turn order as it is now — its own turn reached again since it was armed, wherever it now sits.)
        const index = (combat.turns ?? []).findIndex((entry) => (armed.tokenId ? entry?.tokenId === armed.tokenId : armed.actorId && entry?.actorId === armed.actorId));
        return combat.round > armed.combat.round + 1 || (combat.round === armed.combat.round + 1 && index >= 0 && combat.turn >= index);
    }
    return Date.now() - armed.at > 60000;
}
function nextHitTurn(combat) {
    for (const [uuid, armed] of pendingNextHit) {
        if (!armed.combat) continue;
        if (combat.id !== armed.combat.id) continue;
        const actor = combat.combatant?.actor ?? combat.combatant?.token?.actor;
        // (Recheck 11: its own token's turn — another token of the same creature isn't it.)
        const mine = armed.tokenId ? combat.combatant?.tokenId === armed.tokenId : actor?.uuid === uuid;
        if (mine) pendingNextHit.delete(uuid);
    }
}
// (Follow-up audit A2, Blood Draw: "1d4 bleed (or 1d6 bleed if the target is an animal)" — the other formula on a creature with that trait.)
function byTargetTrait(plan, target) {
    const rule = plan?.byTrait;
    const traits = target?.actor?.traits;
    const has = rule && (typeof traits?.has === "function" ? traits.has(rule.trait) : [...(traits ?? target?.actor?.system?.traits?.value ?? [])].includes(rule.trait));
    if (!has) return plan;
    const success = { ...plan.resolution.outcomes.success, damage: { mode: "formulas", formulas: [{ formula: rule.formula }], rollScope: "outcome" } };
    return { ...plan, resolution: { ...plan.resolution, outcomes: { ...plan.resolution.outcomes, success } } };
}

// Each monster's last Strike, hit or miss (batch 36): the creature a follow-up acts on, and the Strike's degree.
// Keep evidence on the Strike it belongs to. A later attack, action, or movement
// closes the window even when the roll's weapon lookup is still running.
const previousWindows = new Map();
function previousEvent(message) {
    const id = (message.token?.actor ?? message.actor)?.uuid;
    const context = message.flags?.pf2e?.context;
    if (!id) return null;
    if (context?.type === "attack-roll") {
        const window = { origin: message.flags.pf2e.origin?.uuid, target: context.target?.token, victim: context.target?.actor, at: Date.now(), turn: turnKey(message.token) };
        previousWindows.set(id, window);
        return window;
    }
    if (["skill-check", "spell-attack-roll", "perception-check"].includes(context?.type) ||
        (!context?.type && message.flags?.pf2e?.origin?.type === "spell")) previousWindows.delete(id);
    return null;
}

async function previousUse(item, plan, source, targets, prior, window) {
    const refuse = text => { ui.notifications.warn(item.name + ": " + text); return null; };
    if (!window || prior?.window !== window || !window.target || !window.origin || !prior.from ||
        uuidOf(source) !== prior.from || strictProblem(prior, source) || Date.now() - window.at > ACTIVITY_WAIT ||
        !["success","criticalSuccess"].includes(prior.context.outcome) || !["melee","weapon"].includes(prior.strike?.type))
        return refuse("Use this immediately after the required successful Strike by this token.");
    if (targets.length && (targets.length !== 1 || uuidOf(targets[0]) !== window.target))
        return refuse("Use this on the creature just struck.");
    const { strike, victim } = prior;
    const name = strike.name.toLowerCase();
    const traits = strike.system?.traits?.value ?? [];
    if (plan.previous === "flay" && (strike.isRanged || name === "war razor" || traits.includes("unarmed") || strike.isUnarmed))
        return refuse("The prior Strike must use a melee weapon other than the war razor.");
    if (plan.previous === "bond" && (name !== "thorn spike" || victim.actor===item.actor.uuid))
        return refuse("Use this after damaging another creature with Thorn Spike.");
    if (plan.previous === "tooth" && (name !== "jaws" || strike.isRanged)) return refuse("Use this after its jaws Strike.");
    if (["flay","tooth","bond"].includes(plan.previous) && !(window.damage?.actor === victim.actor && window.damage.lost))
        return refuse("The struck creature must have lost HP or temporary HP to that Strike. Check the damage before resolving by hand.");
    if (plan.previous === "blow" && !traits.includes("shove")) return refuse("The prior weapon must have the shove trait.");
    const target = await fromUuid(window.target);
    const here = async () => (await tokenActor(prior.from))?.uuid === item.actor.uuid &&
        (await tokenActor(window.target))?.uuid === victim.actor && sameTurn(window.turn, source);
    if (!target || window.victim !== victim.actor || !await here()) return refuse("The turn or one of the creatures changed.");
    if (plan.previous === "bond") {
        const combat = encounterOf(source);
        plan = { ...plan, bondStart:{ at:game.time.worldTime, combat:combat?.id ?? null,
            initiative:combat?.combatants?.find(c=>c.token?.uuid===prior.from)?.initiative ?? null } };
    }
    if (plan.previous === "quake") {
        const damage = Object.values(strike.system?.damageRolls ?? {});
        if (!enemyOf(source, target) || !window.damage?.lost || window.damage.actor !== victim.actor ||
            !damage.some(d => d.damageType === "bludgeoning")) return refuse("The Strike must have dealt bludgeoning damage to an enemy.");
        if (damage.some(d => d.damageType !== "bludgeoning") && !await gmConfirms(item.name, "Did the enemy lose HP or temporary HP to bludgeoning damage?")) return null;
    }
    if (plan.previous === "shroud") {
        if (name !== "shadow tendril" || strike.isRanged || recipientRefusal({ recipient: { count: 1, within: 5 } }, item.name, source, [target]))
            return refuse("Use this after hitting an adjacent creature with Shadow Tendril.");
        const wisp = source.document ?? source;
        const location = t => [t.x, t.y, t.elevation, t.level?.id ?? t.level].join(":");
        const from = location(wisp), to = location(target);
        if (!await gmConfirms(item.name, "Is the path clear and legal? Step the wisp into the creature's space now?")) return null;
        if (!await here() || from !== location(wisp) || to !== location(target) || previousWindows.has(item.actor.uuid))
            return refuse("The creatures or the last Strike changed.");
        try {
            await wisp.update({ x: target.x, y: target.y, elevation: target.elevation, action: "walk" }, { [MODULE_ID]: { step: true } });
        } catch { /* The move may have landed. */ }
        if (!await here() || !together(wisp, target)) return refuse("The wisp didn't reach the creature. Resolve Shroud by hand.");
    }
    if (plan.previous === "blow" && prior.context.outcome === "criticalSuccess") {
        const failed = plan.resolution.outcomes.failure;
        plan = { ...plan, notes: ["Critical hit. The Will save fails automatically.", ...plan.notes],
            resolution: { ...plan.resolution, kind: "check", check: { roll: "automatic", statistic: "automatic" },
                outcomes: { ...plan.resolution.outcomes, success: failed, criticalSuccess: failed } } };
    }
    return { plan, target: target.object ?? target };
}

const lastStrikes = new Map();
// (Astra's move review: a move card's Strike — the creature's last Strike since the card, its degree and the creature it was at.)
const useStrikes = new Map();
export const strikeFor = (useId) => useStrikes.get(useId) ?? null;
// (Recheck 102) A strict follow-up's hit while its card is being posted — a second press doesn't take it too.
const reservedHits = new Set();
// (Recheck 102) Why a strict follow-up can't use this hit: another token of the same creature made it, or it was an earlier turn.
function strictProblem(fresh, sourceToken) {
    const from = uuidOf(sourceToken);
    if (fresh.from && from && fresh.from !== from) return `that hit was ${fresh.sourceToken?.name ?? "another token"}'s, not this token's`;
    if (!sameTurn(fresh.turn, sourceToken ?? fresh.sourceToken)) return "that hit was on an earlier turn or in an encounter that has ended";
    return null;
}

// (Recheck C1, Eye Ray: "makes a ranged eye ray Strike against an enemy within 60 feet. On a hit, the retriever chooses one of the four options" —
// that Strike, just before, this token's and this turn's, a hit, on an enemy in range still there: its creature and degree; otherwise refused.)
async function boundHit(item, plan, sourceToken, prior) {
    const need = plan.afterHit;
    const say = (why) => { ui.notifications?.warn?.(`${item.name}: ${why}`); return null; };
    const fresh = prior && Date.now() - prior.at <= ACTIVITY_WAIT && prior.target?.actor ? prior : null;
    if (!fresh || String(fresh.strike?.name ?? "").toLowerCase() !== need.strike) return say(`roll its ${need.strike} Strike first — an option is picked on its hit.`);
    if (!["success", "criticalSuccess"].includes(fresh.context?.outcome)) return say(`its ${need.strike} Strike didn't hit — no option.`);
    const why = strictProblem(fresh, sourceToken);
    if (why) return say(`${why}.`);
    const victim = fresh.victim?.token ? await Promise.resolve(fromUuid(fresh.victim.token)).catch(() => null) : null;
    // (Recheck C1 2: the creature it recorded, found again — never the old object when it can't be.)
    const token = victim?.object ?? victim;
    if (!fresh.victim?.token || !token?.actor || (fresh.victim.actor && token.actor.uuid !== fresh.victim.actor)) return say(`the creature its ${need.strike} Strike hit isn't there any more.`);
    const source = sourceToken ?? fresh.sourceToken;
    const refused = recipientRefusal({ recipient: { count: 1, living: false, within: need.within ?? null } }, item.name, source, [token]);
    if (refused) { ui.notifications?.warn?.(refused); return null; }
    // (Recheck C1 2: an enemy as PF2e's alliances have it — enemyOf, as Visceral Reap's.)
    if (need.foe && !enemyOf({ actor: item.actor, document: source?.document ?? source }, token)) return say(`${token.name ?? "that creature"} isn't an enemy of ${item.actor.name}.`);
    const roll = fresh.message?.rolls?.[0];
    return { token, hit: { turn: fresh.turn ?? null, strike: fresh.strike.name, outcome: fresh.context.outcome, total: roll?.total ?? null, natural: roll?.dice?.[0]?.total ?? null, dc: fresh.context.dc?.value ?? null, tokenUuid: uuidOf(token), actorUuid: token.actor.uuid, name: token.name ?? token.actor.name } };
}

// (Follow-up audit C2) Effects on a creature that ride its Strikes. strikeRider { strike, plan }: Freeze Blade's "creatures struck by the
// battleaxe are slowed 1" — its card at each creature that Strike hits while the effect lasts. nextStrike { strike }: Whispering Scythe's soul,
// "the next time he makes a scythe Strike, the soul is released" — gone with a miss; after a hit, gone once that Strike's damage is rolled
// (nextStrikeAfterDamage), its die in that roll.
const strikeKey = (name) => String(name ?? "").toLowerCase().replace(/[^a-z]/g, "");
async function heldEffects(actor, strike, context, target, message) {
    const name = strikeKey(strike?.name);
    const hit = ["success", "criticalSuccess"].includes(context.outcome);
    const sourceToken = message.token ?? null;
    // (Astra's C2 hold 3: an Effect PF2e has expired but not yet removed rides nothing; one card per ability on one hit, however many of its
    // Effects the creature has.)
    const lasting = (effect) => !effect.isExpired && !effect.system?.expired;
    const done = new Set();
    for (const effect of [...(actor.itemTypes?.effect ?? [])]) {
        if (!lasting(effect)) continue;
        const flags = effect.flags?.[MODULE_ID] ?? {};
        const shadow = hit && shadowHit(effect, target, strike);
        if (shadow && !done.has("shadow")) {
            done.add("shadow");
            await postCard({ plan: shadow.hit, item: { name: "Mimic Shadow", uuid: shadow.ability }, sourceActor: actor, sourceToken, tokens: [target], rider: { strikeName: strike.name, cost: "free" } });
        }
        const rider = flags.strikeRider;
        const riderKey = `rider:${rider?.ability ?? rider?.abilityName ?? effect.name}`;
        if (rider?.plan && hit && target?.actor && strikeKey(rider.strike) === name && !done.has(riderKey)) {
            done.add(riderKey);
            const item = rider.ability ? await Promise.resolve(fromUuid(rider.ability)).catch(() => null) : null;
            await postCard({ plan: rider.plan, item: item ?? { name: rider.abilityName ?? effect.name, uuid: null, actor }, sourceActor: actor, sourceToken, tokens: [target], rider: { strikeName: strike.name, cost: "free" } });
        }
    }
}

const hasSoul = (actor) => actor?.itemTypes?.effect?.some((effect) => effect.flags?.[MODULE_ID]?.nextStrike);
async function markSoul(strike, message, context) {
    const actor = strike?.actor;
    if (!["npc", "hazard"].includes(actor?.type)) return;
    const effect = actor.itemTypes?.effect?.find((each) => {
        const waiting = each.flags?.[MODULE_ID]?.nextStrike;
        return waiting && !each.isExpired && !each.system?.expired && strikeKey(waiting.strike) === strikeKey(strike.name);
    });
    if (!effect) return;
    const hit = ["success", "criticalSuccess"].includes(context.outcome);
    await soulAtStrike(actor, effect, strike, context, message, message.token ?? null, hit)
        .catch((error) => console.warn(`${MODULE_ID} | a held soul`, error));
}

// Reserve the holder's queue before looking up the weapon. The damage hook can arrive during either lookup.
// The attack context already names the target, so marking a soul never needs to wait for its document.
async function strikeWithSoul(holder, origin, message, context) {
    return serially(heldKey(holder), async () => {
        const strike = await fromUuid(origin);
        if (strike?.actor && strike.actor.uuid === holder.uuid) await markSoul(strike, message, context);
        return strike;
    });
}
async function soulAtStrike(actor, effect, strike, context, message, sourceToken, hit) {
    const next = effect.flags[MODULE_ID].nextStrike;
    const what = `<strong>${htmlEscape(next.ability ?? effect.name)}</strong>`;
    // (Hold 4: an earlier hit whose damage was never rolled — the soul went with that hit; gone before this Strike's damage can take its die.)
    if (next.hit) {
        const gone = await removeHeld(actor, effect, sourceToken);
        await noteToGM(actor, sourceToken, [gone ? `${what}: the earlier ${htmlEscape(strike.name)} hit's damage was never rolled — its soul went with that hit, so this Strike doesn't get the die.` : `${what}: the earlier ${htmlEscape(strike.name)} hit's damage was never rolled, and its effect couldn't be removed — remove it by hand before this Strike's damage roll.`]);
        return;
    }
    if (!hit) {
        const gone = await removeHeld(actor, effect, sourceToken);
        await noteToGM(actor, sourceToken, [gone ? `${what}: released with that ${htmlEscape(strike.name)} Strike, which missed — gone.` : `${what}: released with that ${htmlEscape(strike.name)} Strike, which missed — but its effect couldn't be removed; remove it by hand.`]);
        return;
    }
    const mark = { origin: message.flags?.pf2e?.origin?.uuid ?? strike?.uuid ?? null, token: uuidOf(sourceToken), target: context.target?.token ?? null };
    await Promise.resolve(effect.setFlag?.(MODULE_ID, "nextStrike", { ...next, hit: mark })).catch(() => null);
    const marked = (actor.itemTypes?.effect ?? []).find((each) => each.id === effect.id)?.flags?.[MODULE_ID]?.nextStrike?.hit;
    if (!marked || !mark.origin || !mark.token || !mark.target) await noteToGM(actor, sourceToken, [`${what}: couldn't tie it to that ${htmlEscape(strike.name)} hit — remove its effect by hand after this Strike's damage roll.`]);
}
// (Holds 3 and 4: the removal read back; the creature's own sheet switch for the same roll option, still on, told.)
async function removeHeld(actor, effect, sourceToken) {
    await Promise.resolve(actor.deleteEmbeddedDocuments("Item", [effect.id])).catch((error) => console.error(`${MODULE_ID} | removing ${effect.name}`, error));
    if ((actor.itemTypes?.effect ?? []).some((each) => each.id === effect.id)) return false;
    const switched = switchesOn(actor, effect.system?.rules);
    if (switched.length) await noteToGM(actor, sourceToken, [htmlEscape(switchWords(actor, switched, "its die"))]);
    return true;
}
// (Follow-up audit C2: that Strike's damage roll — the same weapon, token and target — the effect it waited for gone after it. Astra's hold 4:
// only on positive evidence — the roll's weapon, token and target all known and all the hit's; anything else leaves it.)
export async function nextStrikeAfterDamage(message) {
    const context = message.flags?.pf2e?.context;
    if (context?.type !== "damage-roll") return;
    const origin = message.flags?.pf2e?.origin?.uuid ?? null;
    const token = uuidOf(message.token);
    const target = context.target?.token ?? null;
    if (!origin || !token || !target) return;
    const actor = fromUuidSync?.(origin)?.actor ?? message.actor ?? null;
    if (!actor?.itemTypes?.effect) return;
    return serially(heldKey(actor), () => soulAtDamage(actor, message, origin, token, target));
}
async function soulAtDamage(actor, message, origin, token, target) {
    for (const effect of actor.itemTypes.effect.filter((each) => {
        const hit = each.flags?.[MODULE_ID]?.nextStrike?.hit;
        return hit && hit.origin === origin && hit.token === token && hit.target === target;
    })) {
        const gone = await removeHeld(actor, effect, message.token ?? null);
        if (!gone) await noteToGM(actor, message.token ?? null, [`<strong>${htmlEscape(effect.flags[MODULE_ID].nextStrike.ability ?? effect.name)}</strong>: its Strike's damage is rolled, but its effect couldn't be removed — remove it by hand.`]);
    }
}

// A follow-up's card: on the creature the monster's last Strike hit when that Strike allows it (its results by that Strike's
// degree when they differ); otherwise on the GM's targets, a hit's results, with a line to check the requirement.
async function followUpCard(item, plan, sourceToken, warning, targets = null) {
    const last = lastStrikes.get(item.actor.uuid);
    const fresh = last && Date.now() - last.at <= ACTIVITY_WAIT && last.target?.actor ? last : null;
    const fits = fresh && followUpFits(plan.trigger.followUp, { outcome: fresh.context.outcome, strikeName: fresh.strike.name, ranged: !!fresh.strike.isRanged, attackEffects: fresh.strike.system?.attackEffects?.value ?? [] });
    const token = sourceToken ?? fresh?.sourceToken ?? null;
    if (fits && plan.resolution.check?.statistic === "strike") return degreeCard(fresh.message, item, plan, { ...fresh, sourceToken: token, cost: "action" });
    // (Recheck 10: a strict follow-up uses up that hit — one card from one Strike. Recheck 102: that token's hit, this turn's; the creature it hit
    // found again and still the same creature; the hit reserved while its card posts and spent only once the card is there.)
    if (fits && plan.trigger.followUp.strict) {
        const why = strictProblem(fresh, sourceToken);
        if (why) { ui.notifications?.warn?.(`${item.name}: ${why} — it can't be used now.`); return null; }
        // (Recheck 103: reserved before the victim lookup; after it, still the current hit — a second press, or a newer Strike, doesn't post.)
        if (reservedHits.has(fresh)) return null;
        reservedHits.add(fresh);
        try {
            const victim = fresh.victim?.token ? await Promise.resolve(fromUuid(fresh.victim.token)).catch(() => null) : null;
            const victimToken = victim?.object ?? victim;
            if (lastStrikes.get(item.actor.uuid) !== fresh) return null;
            // (Recheck 104: its turn checked again after the lookup.)
            const late = strictProblem(fresh, sourceToken);
            if (late) { ui.notifications?.warn?.(`${item.name}: ${late} — it can't be used now.`); return null; }
            const lastAction = `Only if that ${fresh.strike.name} Strike was ${item.actor.name}'s last action.`;
            if (fresh.victim?.token && (!victimToken?.actor || (fresh.victim.actor && victimToken.actor.uuid !== fresh.victim.actor))) { ui.notifications?.warn?.(`${item.name}: the creature its Strike hit isn't there any more (or its token is now another creature) — it can't be used now.`); return null; }
            const target = victimToken ?? fresh.target;
            const posted = await postCard({ plan: byTargetTrait(plan, target), item, sourceActor: item.actor, sourceToken: token, tokens: [target], rider: { strikeName: fresh.strike.name, cost: "action" }, warning: [warning, lastAction].filter(Boolean).join(" ") });
            if (posted && lastStrikes.get(item.actor.uuid) === fresh) lastStrikes.delete(item.actor.uuid);
            return posted;
        } finally { reservedHits.delete(fresh); }
    }
    if (fits) return postCard({ plan: byTargetTrait(plan, fresh.target), item, sourceActor: item.actor, sourceToken: token, tokens: [fresh.target], rider: { strikeName: fresh.strike.name, cost: "action" }, warning });
    const need = plan.trigger.followUp;
    // (Recheck 8, Umbral Veil: no hit just before, no card — its requirement isn't the GM's guess.)
    if (need.strict) { ui.notifications?.warn?.(`${item.name}: ${item.actor.name}'s last action wasn't a ${need.melee ? "melee " : ""}Strike that hit — it can't be used now.`); return null; }
    const strike = `${need.on?.length === 1 && need.on[0] === "criticalSuccess" ? "critical hit" : "hit"}${need.strike ? ` with its ${need.strike}` : ""}`;
    const unchecked = `No ${strike} just before was found: check ${item.name}'s requirement.`;
    return postCard({ plan: followUpAsHit(plan), item, sourceActor: item.actor, sourceToken: token, tokens: [...(targets ?? game.user.targets ?? [])].filter(Boolean), warning: [warning, unchecked].filter(Boolean).join(" ") });
}

// PF2e's built-in unarmed attack as a Strike to match against (strikeMatches): its name, melee, the unarmed trait; or null.
async function unarmedStrike(message, origin) {
    if (!/\.Item\.xxPF2ExUNARMEDxx\b/.test(origin ?? "")) return null;
    const actor = message.actor ?? (await fromUuid(origin.split(".Item.")[0]));
    if (!actor) return null;
    const action = (actor.system?.actions ?? []).find((entry) => entry.item?.id === "xxPF2ExUNARMEDxx" || entry.slug === "basic-unarmed");
    const traits = [...new Set(["unarmed", ...(action?.item?.system?.traits?.value ?? [])])];
    return { name: action?.label ?? action?.item?.name ?? "Fist", type: "melee", isRanged: false, system: { traits: { value: traits } }, actor };
}

// A monster's or a hazard's Strike that hits and lists riders (Grab, Knockdown, Push, a venom): a card for each. The Strike of
// a Strike activity used just before: a card with the activity's results on a hit.
export async function cardsForRiders(message) {
    const windowBefore = previousEvent(message);
    const context = message.flags?.pf2e?.context;
    if (context?.type !== "attack-roll") return;
    darkAttack(message);
    const origin = message.flags?.pf2e?.origin?.uuid ?? null;
    // (2026-11-03, the Foundry test of Knockback Strike: PF2e's own unarmed attack has no item on the actor — its origin, "…Item.
    // xxPF2ExUNARMEDxx", resolves to nothing — so a Strike feat's card never came for a fist Strike. That Strike, from the actor's own
    // Strike list.)
    const holder = message.token?.actor ?? message.actor;
    const queued = origin && hasSoul(holder);
    let strike = null;
    if (origin) strike = queued ? await strikeWithSoul(holder, origin, message, context) : await fromUuid(origin);
    strike ??= await unarmedStrike(message, origin);
    const actor = strike?.actor;
    // (2026-10-30: a character's Strike after one of its Strike feats, which the feat module plays as Strike activities; nothing else of the
    // monsters' below.)
    const character = actor?.type === "character";
    if (!actor || (!character && !["npc", "hazard"].includes(actor.type))) return;
    if (!character && (!queued || holder.uuid !== actor.uuid) && hasSoul(actor)) {
        await serially(heldKey(actor), () => markSoul(strike, message, context));
    }
    const hit = ["success", "criticalSuccess"].includes(context.outcome);
    const targetToken = context.target?.token ? await fromUuid(context.target.token) : null;
    const target = targetToken?.object ?? targetToken;
    // (Recheck 10: a Strike with no creature to find still comes between — the old hit is gone.)
    if (!target?.actor) lastStrikes.delete(actor.uuid);
    if (windowBefore) windowBefore.victim ??= target?.actor?.uuid;
    if (target?.actor && (!windowBefore || previousWindows.get(actor.uuid) === windowBefore)) lastStrikes.set(actor.uuid, { window: windowBefore, message, actor, strike, target, targetToken, context, sourceToken: message.token ?? null, at: Date.now(), victim: { token: uuidOf(targetToken ?? target), actor: target.actor.uuid ?? null }, from: uuidOf(message.token), turn: turnKey(message.token) });
    // (Follow-up audit C2: effects on it that ride its Strikes — Freeze Blade's, Whispering Scythe's.)
    if (!character) await heldEffects(actor, strike, context, target, message).catch((error) => console.warn(`${MODULE_ID} | a held effect`, error));
    // (A poisoned weapon, batch 41: a weapon Strike, not an unarmed attack; it hits, or a critical miss wastes the poison.)
    const poisoned = pendingPoisons.get(actor.uuid);
    if (poisoned && Date.now() - poisoned.at <= ACTIVITY_WAIT && !(strike.system?.traits?.value ?? []).includes("unarmed")) {
        if (hit && target?.actor) {
            pendingPoisons.delete(actor.uuid);
            await postCard({ plan: poisoned.plan, item: { name: poisoned.name, uuid: poisoned.item.uuid }, sourceActor: actor, sourceToken: message.token ?? null, tokens: [target], rider: { strikeName: strike.name, cost: "free" }, warning: "Only if the Strike dealt damage." });
        } else if (context.outcome === "criticalFailure") pendingPoisons.delete(actor.uuid);
    }
    const armed = pendingNextHit.get(actor.uuid);
    if (armed && nextHitLapsed(armed)) pendingNextHit.delete(actor.uuid);
    else if (armed && hit && target?.actor && String(strike?.name ?? "").toLowerCase().includes(armed.plan.trigger.nextHit.strike)) {
        pendingNextHit.delete(actor.uuid);
        await postCard({ plan: armed.plan, item: armed.item, sourceActor: actor, sourceToken: message.token ?? null, tokens: [target], rider: { strikeName: strike.name, cost: "free" } });
    }
    // (Recheck 104: another attack by it after the activity's hit, its damage still unrolled — the bonus back off before that Strike's damage.)
    const waiting = armedToggles.get(actor.uuid);
    if (waiting?.hit && !pendingActivities.get(actor.uuid)?.toggle) await restoreToggle(actor.uuid, waiting);
    // (Recheck B2: a finished series' counter, its last damage still unrolled, released before this attack; Visceral Reap's unknown asked.)
    const counted = seriesCounters.get(actor.uuid);
    if (counted?.release && !pendingActivities.get(actor.uuid)?.plan?.series) await releaseCounter(actor, counted.pending);
    if (!pendingActivities.get(actor.uuid)?.plan?.series) closeSweep(actor.uuid);
    // (Recheck 105: a finished series' damage windows close at the creature's next attack.)
    if (!pendingActivities.get(actor.uuid)?.plan?.series) seriesAfterAttack(actor);
    // (The activity's Strike, hit or miss, uses it up.)
    const pending = pendingActivities.get(actor.uuid);
    // (Recheck 102: an activity with a toggle is its token's, this turn's — another token of the same actor, or a later turn, doesn't take it.)
    // (Recheck 103: bound whether or not the module owns the toggle.)
    const otherToken = pending?.bound && uuidOf(pending.token) && uuidOf(message.token) && uuidOf(pending.token) !== uuidOf(message.token);
    // (Recheck 102: the GM switching the toggle off on the sheet cancels the activity.)
    const cancelled = pending?.toggle && armedToggles.get(actor.uuid) !== pending.toggle;
    if (pending && (cancelled || Date.now() - pending.at > ACTIVITY_WAIT || (pending.bound && !sameTurn(pending.turn, pending.token)))) await retirePending(actor.uuid);
    else if (pending && !otherToken) {
        // (Recheck 23: a spell's attack roll — its origin a spell, or PF2e's spell options — is never a Strike assist's Strike, whatever its slug;
        // an Effect-granted Strike, a stance's, still is.)
        const options = context.options ?? [];
        const spellRoll = strike?.type === "spell" || options.includes("item:type:spell") || options.some((option) => /^(?:origin:)?item:trait:(?:spell|cantrip)$/.test(option));
        // (A Strike a stance grants: its message's origin is the stance's Effect, so the Strike by its roll options, named on the card.)
        const granted = !["weapon", "melee"].includes(strike?.type) && !(pending.plan.strikeAssist && spellRoll) ? strikesFromOptions(options).find((each) => strikeMatches(pending.plan, each)) : null;
        const used = granted ? { name: granted.name.replace(/\b\w/g, (letter) => letter.toUpperCase()), system: strike?.system ?? {}, actor } : strike;
        // (Recheck 22: an any-Strike assist takes a weapon or natural Strike, never a spell's attack roll.)
        const spellAttack = (pending.plan.hitAction || pending.plan.dictum || pending.plan.nightmare || pending.plan.howl) ? spellRoll || !["weapon", "melee"].includes(strike?.type) : pending.plan.strikeAssist && (spellRoll || (!granted && !["weapon", "melee"].includes(strike?.type)));
        // (Recheck 105: a series takes weapon or natural Strikes only, never a spell's attack roll; a Strike with another weapon ends it.)
        const seriesStrikeRoll = pending.plan.series && !spellRoll && ["weapon", "melee"].includes(strike?.type) && strikeMatches(pending.plan, strike);
        // (Recheck 106: any other attack between — a spell's too — ends it.)
        // (Recheck B2: its toggle back and its counter released at once.)
        // (Astra's move rechecks: this use's own Strike, recorded against it for its move card; a required move not made first — the GM asked —
        // ends the use, its switched-on bonus back off before any damage.)
        const ownStrike = !spellAttack && (seriesStrikeRoll || (!pending.plan.series && (granted || strikeMatches(pending.plan, strike)))) && (!pending.boundTarget || (context.target?.token === pending.boundTarget && (!pending.boundActor || target?.actor?.uuid === pending.boundActor)));
        if (ownStrike && pending.moveUse) {
            useStrikes.set(pending.moveUse, { outcome: context.outcome ?? null, target: target?.actor?.uuid ?? null, weapon: used?.name ?? null, from: uuidOf(message.token) });
            if (useStrikes.size > 200) useStrikes.delete(useStrikes.keys().next().value);
            if (pending.plan.moves.some((group) => group.required && group.when === "before") && !requiredMovesMade(pending.moveCard)
                && !await gmConfirms(pending.item.name, "Its move wasn't placed from its card before this Strike. Did it move first, as printed?")) {
                pendingActivities.delete(actor.uuid);
                if (pending.toggle) await restoreToggle(actor.uuid, pending.toggle);
                await noteToGM(actor, message.token ?? pending.token, [`<strong>${htmlEscape(pending.item.name)}</strong>: no move first, so nothing more from this Strike${pending.toggle ? " — its damage switch is back off" : ""}.`]);
                return;
            }
        }
        if (pending.plan.series && !seriesStrikeRoll) { pendingActivities.delete(actor.uuid); if (pending.toggle) await restoreToggle(actor.uuid, pending.toggle); await releaseCounter(actor, pending); seriesAfterAttack(actor); if (pending.plan.series.perVictim) await finishSeries(pending, actor, message.token ?? pending.token ?? null); }
        if (seriesStrikeRoll && !spellAttack) await seriesStrike(message, pending, { actor, strike: used, target, targetToken, context, hit });
        else if (pending.plan.series) { /* not one of its Strikes */ }
        // (Astra's C4 review: used against one creature — a Strike at another gets nothing from it, and the use waits for its own Strike.)
        else if (!spellAttack && pending.boundTarget && (granted || strikeMatches(pending.plan, strike)) && (context.target?.token !== pending.boundTarget || (pending.boundActor && target?.actor?.uuid !== pending.boundActor))) {
            // (Astra's move recheck: its switched-on bonus would reach this Strike's damage — back off now; said so for its own Strike.)
            if (pending.toggle) await restoreToggle(actor.uuid, pending.toggle);
            await noteToGM(actor, message.token ?? null, [`<strong>${htmlEscape(pending.item.name)}</strong>: that Strike wasn't at the creature it was used against — nothing from ${htmlEscape(pending.item.name)}${pending.toggle ? "; its damage switch is back off, so add its bonus by hand if its own Strike follows" : ""}.`]);
        }
        // (Astra's C4 review, My Fight!: its void bolt only when the creature is beyond its melee reach.)
        else if (!spellAttack && pending.plan.farStrike && strikeMatches(pending.plan, strike) && target && (String(used?.name ?? "").toLowerCase() === pending.plan.farStrike) === withinMeleeReach(message.token ?? pending.token, target, actor)) {
            pendingActivities.delete(actor.uuid);
            const far = String(used?.name ?? "").toLowerCase() === pending.plan.farStrike;
            await noteToGM(actor, message.token ?? null, [`<strong>${htmlEscape(pending.item.name)}</strong>: ${htmlEscape(target.name)} is ${far ? "within its reach — a melee Strike" : `beyond its reach — its ${htmlEscape(pending.plan.farStrike)} Strike`}, not ${htmlEscape(used.name)}; nothing from ${htmlEscape(pending.item.name)}.`]);
        }
        else if (!spellAttack && (granted || strikeMatches(pending.plan, strike))) {
            // (Batch 152, Fan of Daggers: each of its Strikes, a card on a critical hit only.)
            if (pending.left > 1) pending.left--;
            else pendingActivities.delete(actor.uuid);
            // (Overhand Smash: a miss puts its toggle back now; a hit, after the damage roll.)
            if (pending.toggle) { if (hit) { const armed = pending.toggle; if (armedToggles.get(actor.uuid) === armed) armed.hit = { strike: strike?.uuid ?? null, token: uuidOf(message.token), target: context.target?.token ?? null }; } else await restoreToggle(actor.uuid, pending.toggle); }
            // (Strike assist: the degree, hit or miss, for the GMs; they apply the printed result.)
            if (pending.plan.strikeAssist) {
                const degree = { criticalSuccess: "critical hit", success: "hit", failure: "miss", criticalFailure: "critical miss" }[context.outcome] ?? "result unknown";
                        const safe = htmlEscape;
                await noteToGM(actor, message.token ?? null, [`<strong>${safe(pending.item.name)}</strong>: ${safe(used?.name ?? "its Strike")} — ${degree}${target?.name ? ` against ${safe(target.name)}` : ""}. The GM applies its printed result.`]);
            } else if (hit && target?.actor && !(pending.critOnly && context.outcome !== "criticalSuccess")) await activityCard(message, pending, { actor, strike: used, target, targetToken, context });
            // (Follow-up audit C4, Gruesome Strike: immune whatever the result — a miss too, its immunity alone.)
            else if (!hit && pending.plan.strikeImmunity && target?.actor) await activityCard(message, pending, { actor, strike: used, target, targetToken, context });
            // (Follow-up audit A3: a failure that still deals damage — its card by that degree.)
            else if (context.outcome === "failure" && pending.plan.onHit?.missDamage?.length && target?.actor) await activityCard(message, pending, { actor, strike: used, target, targetToken, context });
            // (Focused Assault, batch 43: a failure, not a critical one, still deals the Strike's damage.)
            else if (context.outcome === "failure" && pending.plan.failureDamage && target?.actor) await noteToGM(actor, message.token ?? null, [`<strong>${pending.item.name}</strong>: a failure still deals one ${used.name} Strike's damage to ${target.name}. Roll the Strike's damage from its attack card (not the extra dice).`]);
        }
    }
    if (character) return;
    // Its passives its own Strike sets off ("When the gunmarshal makes a critical hit with a firearm, …"; batch 19): on the
    // creature it hit.
    if (hit && target?.actor) {
        await ready;
        for (const item of actor.itemTypes.action) {
            const plan = compile(item);
            if (plan?.trigger?.reaction || !ownStrikeSetsOff(plan?.trigger, { outcome: context.outcome, strikeName: strike.name, options: context.options ?? [], conditions: [...(target.actor.conditions ?? [])].map((condition) => condition.slug) }) || !plan.resolution || !cardCheck(plan)) continue;
            await postCard({ plan, item, sourceActor: actor, sourceToken: message.token ?? null, tokens: [target], rider: { strikeName: strike.name, cost: "free" } });
        }
    }
    const effects = strike?.system?.attackEffects?.value ?? [];
    if (!hit || !target?.actor) return;
    await ready;
    const strikeName = String(strike?.name ?? "").toLowerCase();
    for (const item of actor.itemTypes.action) {
        const plan = compile(item);
        const trigger = plan?.trigger;
        // Listed by the Strike, or naming it ("hit by the wraith's spectral hand Strike"; batch 28).
        if (trigger?.event !== "strike" || !(effects.includes(trigger.attackEffect) || effects.includes(plan.source?.slug) || (trigger.strikes ?? []).includes(strikeName))) continue;
        // (A critical hit's only, "A creature critically hit by …": not on a plain hit; batch 28.)
        if (!(trigger.on ?? ["success", "criticalSuccess"]).includes(context.outcome)) continue;
        // (Batch 137, Punish Flight: a reaction's Strike that "doesn't have Improved Grab".)
        if ((context.options ?? []).includes("pf2e-automatic-ability-resolution:no-grab") && ["grab", "improved-grab"].includes(trigger.attackEffect ?? plan.source?.slug)) continue;
        // (Its results by the Strike's degree, "Enfeebled 1 (or Enfeebled 2 on a critical hit)"; batch 34.)
        if (plan.resolution?.check?.statistic === "strike") {
            await degreeCard(message, item, plan, { actor, strike, target, targetToken, context, sourceToken: message.token ?? null, cost: trigger.cost ?? "free" });
            continue;
        }
        await postCard({ plan, item, sourceActor: actor, sourceToken: message.token ?? null, tokens: [target], rider: { strikeName: strike.name, cost: trigger.cost ?? "free" } });
    }
}

// A melee Strike that hits a monster or a hazard whose passive answers it ("A creature that hits the pukwudgie with an unarmed
// Strike … takes 3d8 piercing damage"): a card for the attacker (2026-10-10). One for unarmed Strikes only: not for a weapon.
// (Batch 19: also any attack when it says so, "If the arboreal snag takes damage from a piercing attack"; a critical hit only;
// the damage types as a note; its area around the monster, "creatures within 10 feet of the snag".)
async function cardsForHitBy(message) {
    const context = message.flags?.pf2e?.context;
    if (context?.type !== "attack-roll" || !["success", "criticalSuccess"].includes(context.outcome)) return;
    const options = context.options ?? [];
    const domains = context.domains ?? [];
    const ranged = options.includes("item:ranged") || domains.some((domain) => /^ranged-/.test(domain)) || !(options.includes("item:melee") || domains.some((domain) => /^melee-/.test(domain)));
    const unarmed = options.includes("item:category:unarmed") || options.includes("item:trait:unarmed");
    const targetToken = context.target?.token ? await fromUuid(context.target.token) : null;
    const defender = targetToken?.actor;
    const attacker = message.token?.object ?? message.token ?? null;
    if (!defender || !["npc", "hazard"].includes(defender.type) || !attacker?.actor) return;
    await ready;
    for (const item of defender.itemTypes.action) {
        const plan = compile(item);
        const trigger = plan?.trigger;
        // (A reaction is offered to the GM instead: scripts/reactions.js.)
        if (trigger?.reaction || !hitSetsOff(trigger, { outcome: context.outcome, ranged, unarmed }) || !plan.resolution || !cardCheck(plan)) continue;
        const tokens = plan.targeting?.target === "the attacker" ? [attacker] : plan.targeting?.area?.type === "emanation" ? tokensAround(targetToken, Number(plan.targeting.area.value) || 0, { foes: !!plan.targeting.area.foes }) : [];
        await postCard({ plan, item, sourceActor: defender, sourceToken: targetToken, tokens, cause: `hit by ${attacker.name ?? attacker.actor.name}`, warning: damageNote(trigger) });
    }
}

// Damage on a monster whose passive answers it ("When the penanggalan takes slashing damage, their wound spews bile on adjacent
// creatures"; batch 19): its card on the creatures around it, or on the creature whose turn it is (taken as the attacker); the
// damage types as a note for the GM (PF2e doesn't say which it was).
async function cardsForDamaged(actor, amount) {
    if (!["npc", "hazard"].includes(actor?.type)) return;
    await ready;
    const passives = actor.itemTypes.action.map((item) => ({ item, plan: compile(item) })).filter(({ plan }) => plan?.trigger?.event === "damaged" && !plan.trigger.reaction && plan.resolution && cardCheck(plan));
    if (!passives.length) return;
    const token = actor.getActiveTokens(false, true)[0] ?? null;
    const attacker = game.combat?.combatant?.token ?? null;
    for (const { item, plan } of passives) {
        const tokens = plan.targeting?.target === "the attacker" ? (attacker && attacker.id !== token?.id ? [attacker.object ?? attacker] : []) : plan.targeting?.area?.type === "emanation" ? tokensAround(token, Number(plan.targeting.area.value) || 0, { foes: !!plan.targeting.area.foes }) : [];
        await postCard({ plan, item, sourceActor: actor, sourceToken: token, tokens, cause: `took ${amount} damage`, warning: damageNote(plan.trigger) });
    }
}

// A creature aiming an effect at a monster or a hazard (2026-10-10, batch 17): its skill check or attack roll at it (Demoralize),
// or the monster's save against a targeted spell or effect (not an area's). { defender, attacker } (token documents), the
// effect's traits and whether it's a spell; null for any other message.
export async function targetedEvent(message) {
    const context = message.flags?.pf2e?.context;
    if (!context?.type || message.flags?.[MODULE_ID]) return null;
    const options = context.options ?? [];
    const traits = [...new Set([...(context.traits ?? []).map((trait) => trait?.name ?? trait), ...options.filter((option) => option.startsWith("item:trait:")).map((option) => option.slice(11))])];
    const spell = options.includes("item:type:spell");
    if (["skill-check", "attack-roll", "spell-attack-roll"].includes(context.type)) {
        const defender = context.target?.token ? await fromUuid(context.target.token) : null;
        return defender && message.token ? { defender, attacker: message.token, traits, spell, kind: context.type } : null;
    }
    if (context.type === "saving-throw" && !options.some((option) => /^item:area\b|^area-effect$/.test(option))) {
        const attacker = context.origin?.token ? await fromUuid(context.origin.token) : null;
        return attacker && message.token && attacker.id !== message.token.id ? { defender: message.token, attacker, traits, spell, kind: context.type } : null;
    }
    return null;
}

// Does the event set off this trigger ("targets the hound with a mental effect", "… or spell")?
// (Batch 263: trigger.any — anything aimed at it, Slack of Opportunity's hostile action.)
// (Batch 300: trigger.attack — an attack roll only, Shielding Stone's.)
export const targetedSetsOff = (trigger, event) => trigger?.event === "targeted-by" && (!trigger.attack || ["attack-roll", "spell-attack-roll"].includes(event.kind)) && (trigger.any || (trigger.traits ?? []).some((trait) => event.traits.includes(trait)) || (trigger.spells && event.spell));

// A monster's passive that answers it (Otherworldly Mind): its card on the creature that aimed the effect.
async function cardsForTargeted(message) {
    const event = await targetedEvent(message);
    const defender = event?.defender?.actor;
    if (!defender || !["npc", "hazard"].includes(defender.type) || !event.attacker.actor || event.attacker.disposition === event.defender.disposition) return;
    await ready;
    for (const item of defender.itemTypes.action) {
        const plan = compile(item);
        if (plan?.trigger?.reaction || !targetedSetsOff(plan?.trigger, event) || !plan.resolution || !cardCheck(plan)) continue;
        await postCard({ plan, item, sourceActor: defender, sourceToken: event.defender, tokens: [event.attacker.object ?? event.attacker], cause: `targeted by ${event.attacker.name}` });
    }
}

// Golem Antimagic (batch 28): a spell's attack roll against a golem, or the golem's save against a spell (an area's too): harmed
// (PF2e's untyped damage roll instead of the spell's usual effect), healed (the GM's note; an area's healing roll), slowed (a
// card applying Slowed 1 for 2d6 rounds, or that round for an area), or immune (the GM's note), as its list says.
async function cardsForGolem(message) {
    const context = message.flags?.pf2e?.context;
    if (!context?.type || message.flags?.[MODULE_ID]) return;
    const options = context.options ?? [];
    const defender = ["attack-roll", "spell-attack-roll"].includes(context.type) ? (context.target?.token ? await fromUuid(context.target.token) : null) : context.type === "saving-throw" ? message.token : null;
    const actor = defender?.actor;
    if (actor?.type !== "npc") return;
    const spell = message.item?.type === "spell" ? message.item : message.flags?.pf2e?.origin?.uuid ? await fromUuid(message.flags.pf2e.origin.uuid).catch(() => null) : null;
    if (spell?.type !== "spell" && !options.includes("item:type:spell")) return;
    await ready;
    const item = actor.itemTypes.action.find((entry) => compile(entry)?.builtin === "golem-antimagic");
    if (!item || spell?.actor?.uuid === actor.uuid) return;
    const plan = compile(item);
    const kinds = [
        ...(context.traits ?? []).map((trait) => trait?.name ?? trait),
        ...options.filter((option) => /^(?:origin:)?item:trait:/.test(option)).map((option) => option.replace(/^(?:origin:)?item:trait:/, "")),
        ...(spell?.system?.traits?.value ?? []),
        ...Object.values(spell?.system?.damage ?? {}).map((entry) => entry?.type).filter(Boolean),
        spell?.name ?? ""
    ];
    const area = options.some((option) => /^(?:origin:)?item:area\b|^area-effect$/.test(option)) || Boolean(spell?.system?.area);
    const answer = golemAnswer(plan, { kinds, area });
    const name = defender.name ?? actor.name;
    const what = spell?.name ?? "this spell";
    const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
    const speaker = ChatMessage.getSpeaker({ actor, token: defender ?? undefined });
    if (answer.kind === "harmed" || (answer.kind === "healed" && answer.formula)) {
        const DamageRoll = damageRollClass();
        const roll = await new DamageRoll(`(${answer.formula})[${answer.kind === "harmed" ? "untyped" : "healing"}]`).evaluate();
        await roll.toMessage({ speaker, flavor: `<strong>${escape(item.name)}</strong>: ${escape(name)} is ${answer.kind} by ${escape(what)}${answer.kind === "harmed" ? ", instead of its usual effect" : ", and loses Slowed"}` });
    } else if (answer.kind === "healed") {
        await noteToGM(actor, defender, [`<strong>${escape(item.name)}</strong>: ${escape(name)} is healed by ${escape(what)}: instead of its usual effect, it loses Slowed and regains Hit Points equal to half the damage the spell would have dealt.`]);
    } else if (answer.kind === "slowed") {
        const rounds = answer.rounds ?? (await new Roll("2d6").evaluate()).total;
        const none = { mode: "none", multiplier: 0, sourceComponentIds: [] };
        const row = (effects) => ({ damage: { ...none }, effects });
        const slowed = { kind: "condition", slug: "slowed", value: 1, duration: { mode: "fixed", value: rounds, unit: "rounds", expiry: "turn-end", anchor: "effect-start" } };
        const card = { modelVersion: 13, source: { name: item.name }, rank: 1, traits: [], activation: { time: "free", traits: [] }, automation: { level: "automatic" }, targeting: { target: "self", range: null, area: null }, trigger: { event: "use" }, resolution: { kind: "check", check: { roll: "automatic", statistic: "automatic" }, sharedDamage: null, outcomes: { criticalSuccess: row([slowed]), success: row([slowed]), failure: row([slowed]), criticalFailure: row([slowed]) } } };
        await postCard({ plan: card, item, sourceActor: actor, sourceToken: defender, tokens: [defender.object ?? defender], cause: `slowed by ${what}, ${rounds} round${rounds === 1 ? "" : "s"}, instead of its usual effect` });
    } else {
        await noteToGM(actor, defender, [`<strong>${escape(item.name)}</strong>: ${escape(name)} is immune to ${escape(what)}.`]);
    }
}

const htmlEscape = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
const hiddenTokenOf = (token) => Boolean(token?.hidden ?? token?.document?.hidden);

// A passive on a creature a monster holds, as a turn starts or ends (2026-10-10, batch 20): on the held creature's turn, its
// holder's ("A creature that starts its turn grabbed by the baatamidar must …"); on the monster's own turn, each creature it
// holds ("at the end of its turn, all creatures it has grabbed take …"). Swallowed: the "Swallowed by …" effect
// names the monster. Grabbed: PF2e's grabbed or restrained, within the monster's reach (PF2e doesn't say who holds it: a note).
async function cardsForGrabTurn(combatant, at) {
    const token = combatant?.token;
    const actor = token?.actor;
    const scene = token?.parent;
    if (!actor || !scene) return;
    await ready;
    const grid = gridOf(scene);
    const holding = (holder, other) => {
        const swallowed = (other.actor?.itemTypes?.effect ?? []).some((effect) => [holder.uuid, holder.actor?.uuid].includes(effect.flags?.[MODULE_ID]?.swallowed?.byToken) || effect.flags?.[MODULE_ID]?.swallowed?.byActor === holder.actor?.uuid);
        const reach = Math.max(5, Number(holder.actor?.system?.attributes?.reach?.base) || 5);
        // (2026-12-20, Astra's full Ability review spec 4: on the same scene Level; and where the grab's Effect names who gave it, only that
        // holder — the GM's warning stays for a grab of unknown source.)
        const holdEffects = (other.actor?.itemTypes?.effect ?? []).filter((effect) => ["grabbed", "restrained"].includes(effect.flags?.[MODULE_ID]?.timedCondition?.slug));
        const knownBy = holdEffects.map((effect) => effect.flags[MODULE_ID].timedCondition.sourceActorUuid).filter(Boolean);
        const byOther = knownBy.length > 0 && !knownBy.includes(holder.actor?.uuid);
        const grabbed = !swallowed && !byOther && ["grabbed", "restrained"].some((slug) => other.actor?.hasCondition?.(slug)) && sameLevel(holder, other) && distanceFeet(box(holder, grid.size), box(other, grid.size), grid) <= reach;
        return { swallowed, grabbed, known: knownBy.includes(holder.actor?.uuid) };
    };
    const living = (other) => !["undead", "construct"].some((trait) => other?.traits?.has?.(trait));
    const sets = (plan, whose, held, heldActor) => plan?.trigger?.event === "grab-turn" && plan.trigger.at === at && plan.trigger.whose === whose && (plan.trigger.hold === "swallowed" ? held.swallowed : held.grabbed) && (!plan.trigger.living || living(heldActor)) && plan.resolution && cardCheck(plan);
    const when = at === "start" ? "as its turn starts" : "as its turn ends";
    // Its turn, held.
    for (const holder of scene.tokens) {
        if (holder.id === token.id || !["npc", "hazard"].includes(holder.actor?.type) || holder.actor.isDead) continue;
        const held = holding(holder, token);
        if (!held.swallowed && !held.grabbed) continue;
        for (const item of holder.actor.itemTypes.action) {
            const plan = compile(item);
            if (!sets(plan, "held", held, actor)) continue;
            await postCard({ plan, item, sourceActor: holder.actor, sourceToken: holder, tokens: [token.object ?? token], cause: `${token.name} held, ${when}`, warning: held.grabbed && !held.known ? `Only if ${holder.name} is the one holding it.` : null, ...(hiddenTokenOf(holder) ? { gmOnly: true } : {}) });
        }
    }
    // The monster's own turn.
    if (!["npc", "hazard"].includes(actor.type) || actor.isDead) return;
    for (const item of actor.itemTypes.action) {
        const plan = compile(item);
        if (plan?.trigger?.event !== "grab-turn" || plan.trigger.whose !== "own") continue;
        const tokens = scene.tokens.filter((other) => other.id !== token.id && other.actor && sets(plan, "own", holding(token, other), other.actor)).map((other) => other.object ?? other);
        if (tokens.length) await postCard({ plan, item, sourceActor: actor, sourceToken: token, tokens, cause: when, warning: plan.trigger.hold === "grabbed" ? `Only the creatures ${token.name} is holding.` : null });
    }
}

// A monster's permanent conditions (batch 21): set to at least their value; told to the GM as the encounter starts.
async function keepPermanent(actor, tell) {
    if (!["npc", "hazard"].includes(actor?.type)) return;
    await ready;
    for (const item of actor.itemTypes.action) {
        const plan = compile(item);
        if (plan?.builtin !== "permanent-condition") continue;
        const lines = [];
        for (const { slug, value } of plan.conditions ?? []) {
            const current = actor.getCondition?.(slug);
            const wanted = Number(value) || null;
            if (current && (!wanted || (current.value ?? 0) >= wanted)) continue;
            if (wanted && current) await game.pf2e.ConditionManager.updateConditionValue(current.id, actor, wanted);
            else await actor.increaseCondition(slug, wanted ? { value: wanted } : {});
            lines.push(`${slug}${wanted ? ` ${wanted}` : ""}`);
        }
        if (tell && lines.length) await ChatMessage.create({ content: `<p><strong>${item.name}</strong>: ${actor.name} is ${lines.join(", ")} for good${plan.noReactions ? " and can't use reactions" : ""}${plan.quickenedFor === "strike" ? " (its extra action only to Strike)" : ""}.</p>`, speaker: ChatMessage.getSpeaker({ actor }), whisper: ChatMessage.getWhisperRecipients("GM").map((user) => user.id) });
    }
}

// A monster's abilities that act as it dies ("When the skeleton is destroyed, … adjacent creatures take 2d6 slashing damage"):
// a card for the creatures in their area around it, once for each death (2026-10-10). One with no area: a card with no
// targets, for the GM to target.
const recentDeaths = new Map();
async function cardsForDeath(actor) {
    if (!["npc", "hazard"].includes(actor?.type)) return;
    const last = recentDeaths.get(actor.uuid);
    if (last && Date.now() - last < 30 * 1000) return;
    await ready;
    // Undying Myth (batch 41): a note for the GM, who keeps its Mythic Points.
    const undying = actor.itemTypes.action.map((item) => ({ item, plan: compile(item) })).find(({ plan }) => plan?.builtin === "mythic" && plan.kind === "undying");
    if (undying) {
        recentDeaths.set(actor.uuid, Date.now());
        const hp = undying.plan.amount ?? Math.floor((actor.system?.attributes?.hp?.max ?? 0) * (undying.plan.fraction ?? 0.5));
        await noteToGM(actor, actor.getActiveTokens(true, true)[0]?.document ?? null, [`<strong>${undying.item.name}</strong>: if it has a Mythic Point left, it spends them all and stays standing and conscious with ${hp} Hit Points.`]);
    }
    const deaths = actor.itemTypes.action.map((item) => ({ item, plan: compile(item) })).filter(({ plan }) => plan?.trigger?.event === "death" && plan.resolution && (cardCheck(plan) || plan.resolution.kind === "healing"));
    if (!deaths.length) return;
    recentDeaths.set(actor.uuid, Date.now());
    const token = actor.getActiveTokens(true, true)[0] ?? null;
    for (const { item, plan } of deaths) {
        // Only the creatures of the kind it names (Verdant Burst's plant creatures; batch 28).
        const tokens = tokensAround(token, Number(plan.targeting?.area?.value) || 0).filter((other) => traitsFit(other.actor?.traits ?? other.document?.actor?.traits, plan.targeting?.traits));
        if (plan.resolution.kind === "healing") await deathHealing(item, plan, actor, token, tokens);
        else await postCard({ plan, item, sourceActor: actor, sourceToken: token, tokens, cause: "as it dies" });
    }
}

// Healing as it dies (Verdant Burst): PF2e's own healing roll, with its buttons to apply it to the selected tokens; the creatures
// it reaches and its other words (difficult terrain) in the roll's heading, for the GM.
async function deathHealing(item, plan, actor, token, tokens) {
    const formula = plan.resolution.native?.healing?.components?.[0]?.formula;
    if (!formula) return;
    const DamageRoll = damageRollClass();
    const roll = await new DamageRoll(`(${formula})[healing]`).evaluate();
    const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
    const kind = [...(plan.targeting?.traits?.all ?? []), (plan.targeting?.traits?.any ?? []).join(" or ")].filter(Boolean).join(" ");
    const who = tokens.length ? `heals ${tokens.map((other) => escape(other.name)).join(", ")}` : `no ${escape(kind || "creature")} creature within ${Number(plan.targeting?.area?.value) || 0} feet to heal`;
    await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor, token: token ?? undefined }), flavor: `<strong>${escape(item.name)}</strong>: as ${escape(token?.name ?? actor.name)} dies, ${who}${(plan.notes ?? []).length ? `<br>${plan.notes.map(escape).join(" ")}` : ""}` });
}

// The creatures (on either side) within radius feet of the token's space, measured as auras are.
// (Batch 229, foes: only the creatures of another disposition — "each foe within 5 feet".)
// (2026-12-20, Astra's review: a creature on another of the scene's levels, at the same elevation, isn't beside it — Foundry 14's Levels.)
export const sameLevel = (a, b) => {
    const level = (token) => token?.level?.id ?? token?.level ?? token?._source?.level ?? null;
    return !level(a) || !level(b) || level(a) === level(b);
};
// (Recheck 9: its healing of itself, shared by the sheet and its reactions — the posted roll, or null when nothing was rolled or written.)
// (A troop's current Hit Point threshold: the smallest segment top at or above its Hit Points now.)
function thresholdTop(hp) {
    const current = Number(hp?.value) || 0;
    return (hp?.thresholds ?? []).map((entry) => Number(entry?.hp)).filter(Number.isFinite).sort((a, b) => a - b).find((value) => value >= current) ?? null;
}

export async function healSelf(item, plan, sourceToken, warning = null) {
    const formula = plan.resolution.native?.healing?.components?.[0]?.formula;
    // (Saves audit pilot, Rebuild: "only if it is near suitable rock or rubble" — the GM confirms first; no, and nothing is rolled.)
    if (formula && plan.confirmRequires && plan.requires) {
        const DialogV2 = globalThis.foundry?.applications?.api?.DialogV2;
        // (Recheck 7: no dialog to ask — the GM's by hand, not assumed.)
        // (Recheck 19: with private words the GM decides on the whole printed text — its once-per-round, per-day, per-corpse limits
        // included — not just the one sentence; the requirement alone when there's no text.)
        const words = String(plan.requires).replace(/[&<>"']/g, "");
        const printed = plan.privateWords ? String(plan.gmText ?? `${plan.requires}.`).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]) : null;
        if (!DialogV2?.confirm) { await noteToGM(item.actor, sourceToken, [printed ? `<strong>${item.name}</strong>, as printed: ${printed} — roll its healing by hand if it can.` : `<strong>${item.name}</strong>: only if ${words} — roll its healing by hand if so.`]); return null; }
        const yes = await DialogV2.confirm({ window: { title: item.name }, content: printed ? `<p>${printed}</p><p>Can it do this now?</p>` : `<p>Only if ${words}. Is it?</p>` }).catch(() => false);
        if (!yes) { await noteToGM(item.actor, sourceToken, [plan.privateWords ? `<strong>${item.name}</strong>: not used — the GM said it can't now.` : `<strong>${item.name}</strong>: not used — the GM said it isn't ${words.replace(/^it is /, "")}.`]); return null; }
    }
    let posted = null;
    if (formula) {
        const capped = Boolean(plan.capAtThreshold);
        const hp = item.actor.system?.attributes?.hp ?? {};
        const top = capped ? thresholdTop(hp) : null;
        const before = Number(hp.value) || 0;
        const DamageRoll = damageRollClass();
        // (A plain roll when the module writes the healing — no PF2e Apply on it to heal a second time.)
        const made = top !== null ? new Roll(formula) : new DamageRoll(`(${formula})[healing]`);
        const evaluated = await made.evaluate();
        const roll = evaluated?.toMessage ? evaluated : Object.assign(made, { total: evaluated?.total ?? made.total });
        const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
        // (Save audit, Recovery: its printed words, where it is and what it needs, to the GMs alone — the roll public.)
        const lines = plan.privateWords ? [] : [plan.requires ? `Only if: ${plan.requires}.` : null, ...(plan.notes ?? [])].filter(Boolean).map(escape);
        if (plan.privateWords && plan.gmText) await Promise.resolve(ChatMessage.create({ content: `<p><strong>${escape(item.name)}</strong>, as printed — for the GM:</p><p>${escape(plan.gmText)}</p>`, speaker: { alias: "GM" }, whisper: (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id) })).catch(() => null);
        // (Recheck 7: a hidden creature's healing is the GMs' roll, the speaker unnamed.)
        const secret = hiddenTokenOf(sourceToken);
        const gmIds = (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id);
        // (Recheck 9, Bolster the Wounded: "can't increase … beyond the maximum of its current Hit Point threshold" — a troop's segment top,
        // the healing applied by the module, capped and read back; thresholds unknown, the GM caps it by hand.)
        // (Recheck 10: the cap from the plan; the receipt posted first — with no PF2e Apply button when the module writes the healing — then the
        // write, so a failed post changes nothing and a written heal is never offered again.)
        if (top !== null) lines.push("Up to its current threshold's maximum.");
        posted = await Promise.resolve(roll.toMessage({ speaker: secret ? { alias: "GM" } : ChatMessage.getSpeaker({ actor: item.actor, token: sourceToken ?? undefined }), flavor: `<strong>${escape(item.name)}</strong>: ${escape(sourceToken?.name ?? item.actor.name)} heals itself${lines.length ? `<br>${lines.join(" ")}` : ""}`, ...(secret ? { whisper: gmIds, blind: true } : {}) }, secret ? { rollMode: "blindroll" } : {})).catch(() => null);
        // (Recheck 11: its Hit Points and threshold read again as it's written — damage taken meanwhile counts — and the gain said as read back.)
        if (posted && top !== null) {
            const nowHp = item.actor.system?.attributes?.hp ?? {};
            const current = Number(nowHp.value) || 0;
            const cap = thresholdTop(nowHp) ?? top;
            const gain = Math.max(0, Math.min(roll.total, cap - current));
            if (gain > 0) await Promise.resolve(item.actor.update({ "system.attributes.hp.value": current + gain })).catch(() => null);
            const after = Number(item.actor.system?.attributes?.hp?.value) || 0;
            if (after !== current + gain) await noteToGM(item.actor, sourceToken, [`<strong>${escape(item.name)}</strong>: rolled ${roll.total}, but the healing couldn't be written — the GM heals it by hand (at most to ${cap}).`]);
            else await Promise.resolve(posted.update?.({ flavor: `${posted.flavor ?? ""} Applied: ${after - current} (from ${current}; its threshold's maximum is ${cap}).` })).catch(() => null);
        }
    }
    const recharge = rechargeFormula(item, plan);
    if (recharge) await noteToGM(item.actor, sourceToken, [warning, await startRecharge({ actor: item.actor, item, formula: recharge, tokenUuid: sourceToken?.document?.uuid ?? sourceToken?.uuid ?? null })].filter(Boolean));
    return posted;
}

async function chainCards(item, plan, sourceToken, chosen, warning) {
    if (chosen.length !== 1) { ui.notifications?.warn?.(`${item.name}: target its one primary creature first.`); return; }
    const primary = chosen[0];
    // (Recheck 11: "a primary target within 100 feet" — on its scene and Level, elevation counted, before anything's rolled.)
    const reach = Number(/^(\d+) feet$/.exec(String(plan.targeting?.range ?? ""))?.[1]) || null;
    const from = sourceToken?.document ?? sourceToken;
    const to = primary.document ?? primary;
    const sceneOf = from?.parent;
    const gridAt = sceneOf ? gridOf(sceneOf) : null;
    if (reach && (!gridAt || to?.parent !== sceneOf && to?.parent?.id !== sceneOf?.id || !sameLevel(from, to) || distanceFeet(box(from, gridAt.size), box(to, gridAt.size), gridAt) > reach)) { ui.notifications?.warn?.(`${item.name}: its primary target must be within ${reach} feet of ${sourceToken?.name ?? item.actor.name}, on its Level.`); return; }
    const component = plan.resolution.sharedDamage.components[0];
    const kinds = /\[([^\]]+)\]\s*$/.exec(component.formula)?.[1] ?? "untyped";
    const roll = await new Roll(component.formula.replace(/\[[^\]]+\]\s*$/, "")).evaluate();
    const secret = hiddenTokenOf(sourceToken) || hiddenTokenOf(primary);
    const gmIds = (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id);
    await roll.toMessage({ speaker: secret ? { alias: "GM" } : ChatMessage.getSpeaker({ actor: item.actor, token: sourceToken ?? undefined }), flavor: `<strong>${String(item.name).replace(/[&<>"']/g, "")}</strong>: damage, the same for every bolt`, ...(secret ? { whisper: gmIds } : {}) });
    const fixed = (check, keepRecharge) => {
        const next = foundry.utils.deepClone(plan);
        delete next.chain;
        next.resolution.sharedDamage.components = [{ ...component, formula: `${roll.total}[${kinds}]` }];
        if (check) next.resolution.check = check;
        if (!keepRecharge && next.trigger?.recharge) { next.trigger = { ...next.trigger }; delete next.trigger.recharge; }
        return next;
    };
    const primaryPlan = fixed(null, true);
    primaryPlan.lockTargets = true;
    await postCard({ plan: primaryPlan, item, sourceActor: item.actor, sourceToken, tokens: [primary], warning });
    const at = primary.document ?? primary;
    const scene = at?.parent;
    const grid = scene ? gridOf(scene) : null;
    const source = sourceToken?.document ?? sourceToken;
    const near = grid ? scene.tokens.filter((other) => (other.uuid ?? other.id) !== (at.uuid ?? at.id) && (other.uuid ?? other.id) !== (source?.uuid ?? source?.id) && sameLevel(at, other) && other.actor?.isOfType?.("creature") && !(other.actor.isDead ?? false))
        .map((other) => ({ other, feet: distanceFeet(box(at, grid.size), box(other, grid.size), grid) })).filter(({ feet }) => feet <= plan.chain.within).sort((a, b) => a.feet - b.feet) : [];
    const arcs = near.slice(0, plan.chain.count);
    if (!arcs.length) return;
    // (Recheck 11: Use my targets on the arcs swaps only creatures tied at the boundary; the closer ones stay. A hidden primary isn't named.)
    const boundary = arcs.at(-1).feet;
    const tied = near.filter(({ feet }) => feet === boundary);
    const tie = near.length > arcs.length && near[arcs.length].feet === boundary && !hiddenTokenOf(near[arcs.length].other) ? ` ${near[arcs.length].other.name} is as close as the last: the GM may swap them.` : "";
    const arcPlan = fixed(plan.chain.check, false);
    arcPlan.arcSwap = { keep: near.filter(({ feet }) => feet < boundary).map(({ other }) => other.uuid), tied: tied.map(({ other }) => other.uuid), count: arcs.length };
    if (!(near.length > arcs.length && near[arcs.length].feet === boundary)) arcPlan.lockTargets = true;
    await postCard({ plan: arcPlan, item, sourceActor: item.actor, sourceToken, tokens: arcs.map(({ other }) => other.object ?? other), warning: `The arcs from ${hiddenTokenOf(primary) ? "the primary target" : primary.name ?? at.name}: the same ${roll.total} damage.${tie}` });
}

// A creature's senses' slugs, as PF2e keeps them ("greater-darkvision"); null when the sheet doesn't say.
const sensesOf = (actor) => [...(actor?.system?.perception?.senses ?? actor?.perception?.senses ?? [])].map((sense) => sense?.type ?? sense?.slug ?? sense).filter((type) => typeof type === "string");

// (Recheck 8: an area the printed text fixes — the swarm's space, "within 15 feet" — gathered from the source, the same at posting and on retarget.)
// An area of its own — its space, or around it: only ever the creatures found there (recheck 88/89).
const ownArea = (plan) => Boolean(plan?.targeting?.inSpace || plan?.targeting?.around);

export function areaRecipients(plan, sourceToken) {
    const source = sourceToken?.document ?? sourceToken;
    const scene = source?.parent;
    const grid = scene ? gridOf(scene) : null;
    if (!grid || !(plan.targeting?.around || plan.targeting?.inSpace)) return null;
    const feet = plan.targeting.inSpace ? 0 : Number(plan.targeting.area?.value) || 0;
    // (Recheck 33: "each enemy in its space" — not its own side.)
    return scene.tokens.filter((other) => (other.uuid ?? other.id) !== (source.uuid ?? source.id) && sameLevel(source, other) && other.actor?.isOfType?.("creature") && !(other.actor.isDead ?? false)
        && (!plan.targeting.foes || enemyOf(source, other))
        // (Trigger family, Spore Cloud: "any living nonfungus creature" — its mode of being living (by traits where PF2e doesn't say), not of a named trait.)
        && (!plan.targeting.living || (other.actor.modeOfBeing ? other.actor.modeOfBeing === "living" : !(other.actor.system?.traits?.value ?? []).some((trait) => ["undead", "construct"].includes(trait))))
        && !(plan.targeting.notTraits ?? []).some((trait) => (other.actor.system?.traits?.value ?? []).includes(trait))
        // (Recheck 112, Snuff: only those taking that persistent damage.)
        && (!plan.targeting.taking || (other.actor.itemTypes?.condition ?? []).some((condition) => condition.slug === "persistent-damage" && condition.system?.persistent?.damageType === plan.targeting.taking))
        && distanceFeet(box(source, grid.size), box(other, grid.size), grid) <= feet).map((other) => other.object ?? other);
}

// (Recheck 34: "enemy" as PF2e has it — the actors' alliances when both have one; otherwise hostile against friendly by disposition, a
// neutral never an enemy.)
// (Astra's C3 review) An enemy of the token, within the Strike's melee reach of it: "reach-N" on the Strike, else its creature's reach, else 5 feet.
function enemyInReach(source, target, strike) {
    const from = source?.document ?? source;
    const to = target?.document ?? target;
    const grid = from?.parent ? gridOf(from.parent) : null;
    if (!from || !to || !grid || !enemyOf(from, to)) return false;
    const reachTrait = (strike?.system?.traits?.value ?? []).map((trait) => /^reach-(\d+)$/.exec(trait)?.[1]).find(Boolean);
    const reach = Number(reachTrait) || Number(strike?.actor?.system?.attributes?.reach?.base) || 5;
    return sameLevel(from, to) && distanceFeet(box(from, grid.size), box(to, grid.size), grid) <= reach;
}
// (Astra's C4 review, My Fight!: within its longest melee reach.)
function withinMeleeReach(source, target, actor) {
    const from = source?.document ?? source;
    const to = target?.document ?? target;
    const grid = from?.parent ? gridOf(from.parent) : null;
    if (!from || !to || !grid || !sameLevel(from, to)) return false;
    const reaches = (actor?.items?.filter?.((entry) => entry.type === "melee" && !(entry.system?.traits?.value ?? []).some((trait) => /^(?:range|thrown)/.test(trait))) ?? [])
        .map((entry) => Number((entry.system?.traits?.value ?? []).map((trait) => /^reach-(\d+)$/.exec(trait)?.[1]).find(Boolean)) || Number(actor?.system?.attributes?.reach?.base) || 5);
    return distanceFeet(box(from, grid.size), box(to, grid.size), grid) <= Math.max(5, ...reaches);
}
export function enemyOf(source, other) {
    const a = source?.actor, b = other?.actor;
    // (Recheck 35: PF2e's alliance null is an explicit Neutral — never an enemy, whatever the token's disposition; undefined is missing data.)
    if (a?.alliance === null || b?.alliance === null) return false;
    if (typeof a?.isEnemyOf === "function" && a.alliance != null && b?.alliance != null) return a.isEnemyOf(b);
    // (Recheck C1 2: both alliances known and no isEnemyOf to ask — PF2e's own rule, different alliances.)
    if (typeof a?.alliance === "string" && typeof b?.alliance === "string") return a.alliance !== b.alliance;
    const side = (token) => { const value = Number((token?.document ?? token)?.disposition); return value === -2 ? -1 : Math.sign(value) || 0; };
    return side(source) * side(other) < 0;
}

// (Recheck 7, Medic!: "an adjacent creature" — within 5 feet of its source, on its scene, Level and elevation.)
export function adjacentTo(source, token) {
    const a = source?.document ?? source;
    const b = token?.document ?? token;
    const scene = a?.parent;
    const grid = scene ? gridOf(scene) : null;
    if (!grid || !b || (b.parent !== scene && b.parent?.id !== scene.id) || (b.uuid ?? b.id) === (a.uuid ?? a.id)) return false;
    return sameLevel(a, b) && distanceFeet(box(a, grid.size), box(b, grid.size), grid) <= 5;
}

export function tokensAround(placed, radius, { foes = false, hidden = false } = {}) {
    // (Follow-up audit A4, found live: a token on the canvas as well as its document — a placeable's parent isn't its scene.)
    const token = placed?.document ?? placed;
    const scene = token?.parent;
    const grid = scene ? gridOf(scene) : null;
    if (!grid || !radius) return [];
    return scene.tokens.filter((other) => other.id !== token.id && sameLevel(token, other) && other.actor?.isOfType?.("creature") && (hidden || !other.hidden) && !(other.actor.isDead ?? false) && (!foes || other.disposition !== token.disposition) && distanceFeet(box(token, grid.size), box(other, grid.size), grid) <= radius).map((other) => other.object ?? other);
}

// A Strike activity's results on the creature its Strike hit: the activity's save to roll, or its results by the Strike's own
// degree (recorded, as a skill action's roll is) for the GM's Apply.
// Use the prepared action list. The printed creature need not have an unarmed attack.
export function punishReady(source, target) {
    const actor = source?.actor;
    return (actor?.system?.actions ?? []).some(({ item, ready }) => ready !== false && item &&
        strikeMatches({ hitAction: "punish", strikeRanged: false }, item) &&
        !recipientRefusal({ recipient: { count: 1, within: hitReach(actor, item) } }, "Punish Imperfection", source, [target]));
}

function hitReach(actor, strike) {
    const trait = strike?.system?.traits?.value?.find(t => /^reach-\d+$/.test(t));
    return Number(trait?.slice(6)) || actor.getReach?.({ action: "attack", weapon: strike?.isOfType ? strike : null }) || actor.system?.attributes?.reach?.base || 5;
}

function hitProblem(item, plan, source, target, strike) {
    const actor = target?.actor;
    if (!actor?.uuid || actor.uuid !== plan.hitActor || source?.actor?.uuid !== item.actor.uuid ||
        actor.uuid === item.actor.uuid) return "Choose another creature and use the same tokens throughout.";
    const kind = plan.hitAction;
    if (kind === "punish" && !punishReady(source, target)) return "No prepared unarmed Strike in reach.";
    if (kind === "execute" && !actor.hasCondition?.("paralyzed")) return "The creature must be paralyzed.";
    if (kind === "smash" && sizeIndex(actor.size ?? actor.system?.traits?.size?.value) < sizeIndex("med")) return "The creature must be Medium or larger.";
    const weapon = strike ?? item.actor.items?.find?.(i => i.type === "melee" && strikeMatches(plan, i));
    const within = plan.strikeRanged ? Infinity : hitReach(item.actor, weapon);
    return recipientRefusal({ recipient: { count: 1, within } }, item.name, source, [target]);
}

async function prepareHit(item, plan, source, targets) {
    const target = targets[0];
    const bound = { ...plan, hitActor: target?.actor?.uuid };
    const problem = targets.length !== 1 ? "Target exactly one creature." : hitProblem(item, bound, source, target);
    if (problem) { ui.notifications.warn(problem); return null; }
    if (plan.hitAction === "smash" && !await gmConfirms(item.name, "Does that creature have legs?")) return null;
    if (hitProblem(item, bound, source, target)) return null;
    return bound;
}

function hitInstructions(item, plan) {
    const preset = option => toggleOn(item.actor, "all", option);
    switch (plan.hitAction) {
        case "smash": return preset("smash-kneecaps") ? "The switch already adds both bonuses. Wait for Warhammer damage, then switch it off." :
            `Add +${plan.bonus} circumstance to this Warhammer attack. Leave the switch off. Wait for the module to open damage with ${plan.dice} extra.`;
        case "gulp": return preset("gluttonous-gulp") ? "The switch adds the Fangs dice and Athletics bonus. Wait for Fangs damage, then switch it off." :
            `Leave the switch off. Wait for Fangs damage with ${plan.dice} extra piercing. The Drink Blood check includes the bonus.`;
        case "flay": return "Make the War Razor Strike at the same creature. Wait for Flay before rolling damage.";
        case "torment": return "Make a ranged Strike. Wait for the damage switch before rolling damage.";
        case "pin": return "Throw the javelin. Use the card instead of its normal damage.";
        case "execute": return "Make the melee Blade Strike. On any hit, wait for the module to open Critical Damage or tell you to roll it.";
        case "punish": return "Make an unarmed Strike against the triggering creature.";
        case "silence": return "Make a Longsword Strike against that creature.";
    }
}

// PF2e createDamageRollFunctions takes a placeable target and per-roll options.
// Never let it fall back to the GM's selection or open a public roll for a hidden token.
async function nativeHitDamage(actor, source, target, strike, item, plan, context) {
    const option = { gulp: "gluttonous-gulp", smash: "smash-kneecaps" }[plan.hitAction];
    const action = actor.system?.actions?.find(a => strike.uuid && a.item?.uuid === strike.uuid);
    const method = plan.hitAction === "execute" || context.outcome === "criticalSuccess" ? "critical" : "damage";
    if (!target.document || hiddenTokenOf(source) || hiddenTokenOf(target) || !action?.[method]) return false;
    if (option && !item.system?.rules?.some(r => r.key === "DamageDice" && r.predicate?.includes(option))) return false;
    try {
        const rolled = await action[method]({ target, options: option ? [option] : [], mapIncreases: context.mapIncreases });
        if (!rolled) ui.notifications.warn("Damage wasn't confirmed. Check chat before rolling by hand.");
    } catch {
        ui.notifications.warn("Check chat before rolling damage by hand. The damage dialog failed.");
    }
    return true;
}

async function resolveHit(message, pending, { actor, strike, target, targetToken, context }) {
    const { item, plan } = pending;
    const sourceToken = message.token ?? pending.token;
    const check = () => hitProblem(item, plan, sourceToken, target, strike);
    const problem = check();
    if (problem) return ui.notifications.warn(problem);
    const post = save => postCard({ plan: save, item, sourceActor: actor, sourceToken, tokens: [target], rider: { strikeName: strike.name, cost: "activity" } });
    const stillHere = async () => await sameCreature({ victim: pending.boundTarget, actor: plan.hitActor }) &&
        (await tokenActor(uuidOf(sourceToken)))?.uuid === actor.uuid && !check();
    const native = ["execute", "gulp", "smash"].includes(plan.hitAction)
        && await nativeHitDamage(actor, sourceToken, target, strike, item, plan, context);
    if (native && !await stillHere()) return;
    if (plan.hitAction === "torment" || plan.hitAction === "flay") {
        // PF2e beforeRoll deletes an injected option for an off switch in the damage domain.
        // Unlike the all-domain options above, this one needs the sheet switch itself.
        if (toggleOn(actor, plan.hitToggle.domain, plan.hitToggle.option)) return noteToGM(actor, sourceToken, [htmlEscape(item.name) + " is already on. Switch it off after damage."]);
        return armToggle(item, plan.hitToggle, sourceToken, strike.name, 1, { strike: strike.uuid, token: uuidOf(sourceToken), target: pending.boundTarget });
    }
    if (!native && ["gulp", "smash"].includes(plan.hitAction)) {
        const on = toggleOn(actor, "all", plan.hitAction === "gulp" ? "gluttonous-gulp" : "smash-kneecaps");
        await noteToGM(actor, sourceToken, [on ? "Roll damage with the existing sheet bonus." : `Roll damage with ${plan.dice} extra in its dialog.`]);
    }
    if (plan.hitAction === "gulp") {
        if (!await gmConfirms(item.name, "Does he have an action left and want to Drink Blood from this creature?")) return;
        if (!plan.blood) return ui.notifications.warn("Resolve Drink Blood by hand.");
        const has = slug => target.actor.hasCondition?.(slug);
        const automatic = ["paralyzed", "restrained", "unconscious"].some(has) || await gmConfirms(item.name, "Is the creature willing?");
        if (!automatic && !has("grabbed")) return ui.notifications.warn("Drink Blood needs a grabbed, paralyzed, restrained, unconscious or willing victim.");
        if (!await stillHere()) return;
        const blood = structuredClone(plan.blood);
        blood.lockTargets = true;
        blood.increment = "drained";
        if (automatic) blood.resolution.check = { roll: "automatic", statistic: "automatic" };
        else blood.gulpBonus = plan.bonus;
        return post(blood);
    }
    if (plan.hitAction === "pin") {
        const rider = activityRider({ ...plan, onHit: { damage: [`${plan.dice}[piercing]`] } });
        await degreeCard(message, item, rider.plan, { actor, strike, target, targetToken, context, sourceToken, cost: "activity" });
        if (target.actor.traits?.has("incorporeal") || !await gmConfirms(item.name,
            "Is it adjacent to a solid surface, corporeal, not liquid, and unable to escape without effort?") || !await stillHere()) return;
    }
    if (!native && plan.hitAction === "execute") {
        await noteToGM(actor, sourceToken, ["Final Execution makes this hit critical. Use PF2e's Critical Damage once."]);
    }
    return post(plan.onHit.save);
}

async function activityCard(message, pending, { actor, strike, target, targetToken, context }) {
    if (pending.plan.dictum) {
        if (!["success","criticalSuccess"].includes(context.outcome)) return;
        if (uuidOf(message.token)!==pending.plan.originPick.maker.token || toggleOn(actor,"all","devourers-dictum") || !await validDictum(pending.plan,recipientRefusal))
            return noteToGM(actor,pending.token,["Check the origin, reach and sheet switch. Resolve the extra void damage by hand only if needed."]);
    }
    if (pending.plan.nightmare && actor.rollOptions?.all?.["nightmarish-attack"])
        return noteToGM(actor,pending.token,["The sheet bonus is on. Check damage by hand (5d6 mental on a hit, doubled on a critical hit, 2d6 on a failure only)."]);
    if (pending.plan.howl) {
        const source = message.token ?? pending.token;
        const area = pending.plan.onHit.save;
        if (recipientRefusal(pending.plan,pending.item.name,source,[target]))
            return noteToGM(actor,source,["Check the original foe and range before resolving Howling Bullet by hand."]);
        const tokens = areaRecipients({ targeting: { ...area.targeting, around:true } },targetToken ?? target);
        if (!tokens?.length) return noteToGM(actor,source,["Nobody else is in the emanation."]);
        return postCard({ plan:area, item:pending.item, sourceActor:actor, sourceToken:source, tokens });
    }
    if (pending.plan.hitAction) return resolveHit(message, pending, { actor, strike, target, targetToken, context });
    // (Astra's C3 review, Running Poison Strike: "no effect on a Strike that already deals poison damage" — its Strike's own damage read.)
    const unless = pending.plan.onHit?.unlessType;
    if (unless && Object.values(strike.system?.damageRolls ?? {}).some((roll) => roll?.damageType === unless)) {
        await noteToGM(actor, message.token ?? pending.token ?? null, [`<strong>${htmlEscape(pending.item?.name ?? "")}</strong>: that ${htmlEscape(strike.name)} Strike already deals ${htmlEscape(unless)} damage — nothing more.`]);
        return;
    }
    // (Blazing-Talon Surge: "within melee reach of at least one enemy … against that enemy" — an enemy, within that Strike's reach of its token.)
    if (pending.plan.hitGate === "enemy-in-reach" && !enemyInReach(message.token ?? pending.token ?? null, target, strike)) {
        await noteToGM(actor, message.token ?? pending.token ?? null, [`<strong>${htmlEscape(pending.item?.name ?? "")}</strong>: ${htmlEscape(target?.name ?? "that creature")} isn't an enemy within its melee reach — no extra damage or Grab from it.`]);
        return;
    }
    // (Follow-up audit C4, Gruesome Strike: "Regardless of the result, the creature is temporarily immune … for 24 hours" — a creature already immune
    // gets nothing; otherwise its immunity whatever the Strike's degree, then what a hit brings. Astra's C4 review: one write at a time for that
    // creature and source, read back; a write that didn't hold, a line for the GM — a hit's results still come.)
    const strikeImmunity = pending.plan.strikeImmunity;
    if (strikeImmunity && target?.actor) {
        const slug = immunityKey(pending.plan, pending.item?.name);
        const said = (text) => noteToGM(actor, message.token ?? pending.token ?? null, [`<strong>${htmlEscape(pending.item?.name ?? "")}</strong>: ${text}`]);
        const already = await serially(`${target.actor.uuid}:immunity:${slug}:${actor.uuid}`, async () => {
            if (isImmune(immunityFlags(target.actor), { slug, source: actor.uuid })) return true;
            try {
                await target.actor.createEmbeddedDocuments("Item", [immunityEffect(MODULE_ID, strikeImmunity, {
                    ability: { name: pending.item?.name ?? "Strike", slug, img: pending.item?.img },
                    source: { actorUuid: actor.uuid, name: (message.token ?? pending.token)?.name ?? actor.name },
                    time: { worldTime: game.time.worldTime, initiative: game.combat?.started ? game.combat.combatant?.initiative ?? null : null }
                })]);
            } catch { /* Read back below. */ }
            if (!isImmune(immunityFlags(target.actor), { slug, source: actor.uuid })) await said(`mark ${htmlEscape(target.name ?? "that creature")}'s 24-hour immunity to it by hand — the effect wasn't saved.`);
            return false;
        });
        if (already) { await said(`${htmlEscape(target.name ?? "that creature")} is immune to it — nothing more.`); return; }
        if (!["success", "criticalSuccess"].includes(context.outcome)) return;
    }
    // (Extra dice of the Strike's own type: the type of the Strike that hit, batch 27.)
    const strikeType = Object.values(strike.system?.damageRolls ?? {})[0]?.damageType ?? null;
    const rider = activityRider(pending.plan, { strikeType, targetProne: Boolean(target?.actor?.hasCondition?.("prone")), targetTraits: [...(target?.actor?.traits ?? [])] });
    if (!rider) return;
    const sourceToken = message.token ?? pending.token ?? null;
    // (Follow-up audit A3: a degree whose row brings nothing — Cruel Shot's hit with its sheet's own dice — no card.)
    if (pending.plan.linkedQi) {
        const refusal = recipientRefusal({ recipient: { count: 1, living: true } }, pending.item.name, sourceToken, [target]);
        if (refusal) return ui.notifications.warn(refusal);
        if (toggleOn(actor, "damage", "disrupt-qi")) return ui.notifications.warn("Disrupt Qi is on at the sheet. Check its damage and apply Enfeebled by hand.");
        rider.plan.linkedQi = pending.plan.linkedQi;
    }
    const row = rider.plan?.resolution?.outcomes?.[context.outcome];
    const empty = row && row.damage?.mode === "none" && !row.effects?.length && !row.forcedMovement && !row.nativeEffects;
    // (Follow-up audit C4, Retributive Glare: a rider a critical hit alone brings — a plain hit's empty row, no card.)
    if (rider.plan && !(empty && (pending.plan.onHit?.missDamage?.length || pending.plan.onHit?.criticalDamage?.length))) await activityResults(message, pending, rider, { actor, strike, target, targetToken, context, sourceToken });
    // (Batch 127, Clobber: its save only against an off-guard target — a line for the GM.)
    // (Follow-up audit A3: a failure's damage — its degree's row only; a save or skill action comes with a hit alone, Hit 'Em Hard's with a critical one.)
    const landed = ["success", "criticalSuccess"].includes(context.outcome);
    if (!landed) return;
    // (Follow-up audit C4, My Fight!: "a DC 7 flat check (or a DC 12 flat check if … a critical success)" — the critical hit's own save.)
    const criticalSave = context.outcome === "criticalSuccess" ? pending.plan.onHit?.criticalSave : null;
    if (criticalSave?.resolution) {
        await postCard({ plan: criticalSave, item: pending.item, sourceActor: actor, sourceToken, tokens: [target], rider: { strikeName: strike.name, cost: "activity" } });
        return;
    }
    if (rider.save && rider.saveOn && rider.saveOn !== context.outcome) return;
    // (Knuckle Knock: its blast at the creature hit and itself, one roll for both — onHit.withSource.)
    if (rider.save && fitsSize(target.actor.size, rider.size)) await postCard({ plan: rider.save, item: pending.item, sourceActor: actor, sourceToken, tokens: pending.plan.onHit?.withSource && sourceToken ? [target, sourceToken.object ?? sourceToken] : [target], rider: { strikeName: strike.name, cost: "activity" }, ...(rider.saveIf === "off-guard" ? { warning: "Only if the target is off-guard." } : {}) });
    // A skill action after the hit (batch 35: Terrifying Charge's Demoralize): PF2e's basic action, its card on the creature hit.
    const follow = rider.follow ? basics()[rider.follow] : null;
    if (follow && target?.actor) await postCard({ plan: follow, item: pending.item, sourceActor: actor, sourceToken, tokens: [target], rider: { strikeName: strike.name, cost: "activity" } });
}

// Its results by the Strike's own degree, recorded as a skill action's roll is, for the GM's Apply.
async function activityResults(message, pending, rider, { actor, strike, target, targetToken, context, sourceToken }) {
    return degreeCard(message, pending.item, rider.plan, { actor, strike, target, targetToken, context, sourceToken, cost: "activity" });
}

// A card whose results go by the Strike's own degree (a Strike activity's, or a rider's with a critical hit's alternative, batch
// 34): the Strike's roll recorded on it, as a skill action's is.
async function degreeCard(message, item, plan, { actor, strike, target, targetToken, context, sourceToken, cost }) {
    const state = createCard({
        // (Recheck 105: the creature that Strike hit or missed — its card's target fixed, its degree kept.)
        plan: { ...plan, lockTargets: true },
        ability: { name: item.name, uuid: item.uuid },
        source: { actorUuid: actor.uuid, tokenUuid: sourceToken?.document?.uuid ?? sourceToken?.uuid ?? null, name: sourceToken?.name ?? actor.name },
        targets: [{ actorUuid: target.actor.uuid, tokenUuid: targetToken.uuid, name: target.name ?? target.actor.name, dc: context.dc?.value ?? null }],
        rider: { strikeName: strike.name, cost }
    });
    if (!state) return;
    const roll = message.rolls?.[0];
    const rolled = recordRoll(state, state.targets[0].id, { total: roll?.total ?? null, natural: roll?.dice?.[0]?.total ?? null, degree: context.outcome });
    // (Recheck 105: the same audience as any card's — a hidden source or creature makes it the GMs', the speaker unnamed for a hidden source.)
    const hiddenSource = Boolean(hiddenTokenOf(sourceToken));
    const secret = hiddenSource || hiddenTokenOf(targetToken) || hiddenTokenOf(target);
    if (secret) rolled.gmOnly = true;
    if (hiddenSource) rolled.sourceHidden = true;
    const gms = (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id);
    return ChatMessage.create({ content: cardHTML(rolled), speaker: secret && hiddenSource ? { alias: "GM" } : ChatMessage.getSpeaker({ actor, token: sourceToken ?? undefined }), ...(secret ? { whisper: gms } : {}), flags: { [MODULE_ID]: { [FLAG]: rolled } } });
}

// A skill action PF2e has already rolled (a PC's Demoralize, Trip, Grapple,
// Shove, Disarm, Feint, Create a Diversion, Reposition or Escape): a card with
// the roll in, for the GM to apply its result.
const SKILL_ACTIONS = ["demoralize", "trip", "grapple", "shove", "disarm", "feint", "create-a-diversion", "reposition", "escape"];

async function cardForSkillAction(message) {
    const context = message.flags?.pf2e?.context;
    if (!context?.outcome || parseIdentifier(context.identifier)) return;
    const options = context.options ?? [];
    const slug = SKILL_ACTIONS.find((action) => options.includes(`action:${action}`));
    if (!slug) return;
    await ready;
    const plan = basics()[slug];
    if (!plan) return;
    const actor = message.actor ?? (message.speaker?.actor ? game.actors.get(message.speaker.actor) : null);
    if (!actor) return;
    const token = message.token ?? null;
    const targetToken = context.target?.token ? await fromUuid(context.target.token) : null;
    const target = targetToken?.object ?? targetToken;
    const item = await fromUuid(plan.source?.uuid ?? "").catch(() => null);
    const state = createCard({
        plan,
        ability: { name: plan.source?.name ?? slug, uuid: item?.uuid ?? null },
        source: { actorUuid: actor.uuid, tokenUuid: token?.uuid ?? null, name: token?.name ?? actor.name },
        targets: target?.actor ? [{ actorUuid: target.actor.uuid, tokenUuid: targetToken.uuid, name: target.name ?? target.actor.name, dc: context.dc?.value ?? null }] : []
    });
    if (!state) return;
    const roll = message.rolls?.[0];
    const rolled = state.targets.length ? recordRoll(state, state.targets[0].id, { total: roll?.total ?? null, natural: roll?.dice?.[0]?.total ?? null, degree: context.outcome }) : state;
    await ChatMessage.create({ content: cardHTML(rolled), speaker: ChatMessage.getSpeaker({ actor, token: token ?? undefined }), flags: { [MODULE_ID]: { [FLAG]: rolled } } });
}

// --- Rolls --------------------------------------------------------------------

// (2026-10-29) An unsaved copy of the card's item on its user, at the item's level, once PF2e has deleted it — or null.
// (A companion's incapacitation save: an item at the effect level the GM's client worked out, on the roller's own actor — PF2e reads its level.)
function levelStandIn(state, actor) {
    if (!actor) return null;
    try { return new CONFIG.Item.documentClass({ name: state.ability.name, type: "consumable", system: { level: { value: Number.isFinite(state.check.effectLevel) ? Number(state.check.effectLevel) : 1 }, traits: { value: [...new Set([...(state.check.incapacitation ? ["incapacitation"] : []), ...(state.check.traits ?? [])])] } } }, { parent: actor }); } catch (error) { console.warn(`${MODULE_ID} | stand-in item`, error); return null; }
}
function standIn(state, source) {
    const data = source ? standInSource(state.ability, state.plan) : null;
    if (!data) return null;
    try { return new CONFIG.Item.documentClass(data, { parent: source }); } catch (error) { console.warn(`${MODULE_ID} | stand-in item`, error); return null; }
}

// (2026-10-29, the item module's turn auras: an ability uuid that's an Actor — PF2e's check takes an item and throws on anything else, so
// the card's roll did nothing. Only an Item.)
const itemOnly = (found) => (found?.documentName === "Item" ? found : null);

async function rollTarget(message, target) {
    const state = stateOf(message);
    const actor = await fromUuid(target.actorUuid);
    const source = state.source.actorUuid ? await fromUuid(state.source.actorUuid) : null;
    // (Recheck 27: a spell a hazard cast — its incapacitation at the cast rank's level, a stand-in, not the hazard's own action.)
    const castLevel = castLevelSet(state);
    const item = (castLevel ? null : itemOnly(state.ability.uuid ? await fromUuid(state.ability.uuid).catch(() => null) : null)) ?? (Number.isFinite(state.check.effectLevel) || state.check.traits?.length ? levelStandIn(state, actor) : state.check.incapacitation ? standIn(state, source) : null);
    const identifier = rollIdentifier(message.id, target.id);
    // (2026-10-27, Essence Prism: a secret check, as PF2e rolls one with the secret trait — the GM's alone, blind when a player rolls it.)
    // (Astra's review of 93c4edc: a save on a card whose creature is hidden now — when posted or since — rolled privately too.)
    // (Recheck of cc18f10: the card's own secrecy kept apart — a GM rolling on a GM-only card, or a target hidden since; a player's save for its
    // own visible creature on the mirror card stays its own to see.)
    const hiddenSave = state.check.kind === "save" && ((state.gmOnly && game.user.isGM) || hiddenTokenOf(target.tokenUuid ? await fromUuid(target.tokenUuid).catch(() => null) : null));
    // (Re-review 12-22: a check its creature rolls against a target — Grab, Trip, Shove, a skill check — on a GM-only card, or with its creature
    // or its target hidden now: the GM's alone too, as a save is, and its DC not named after a hidden target.)
    const hiddenSourceNow = state.check.kind !== "save" ? hiddenTokenOf(state.source.tokenUuid ? await fromUuid(state.source.tokenUuid).catch(() => null) : null) : false;
    const hiddenTargetNow = state.check.kind !== "save" ? hiddenTokenOf(target.tokenUuid ? await fromUuid(target.tokenUuid).catch(() => null) : null) : false;
    const hiddenCheck = state.check.kind !== "save" && Boolean(state.gmOnly || hiddenSourceNow || hiddenTargetNow);
    const dcOwner = hiddenTargetNow ? "Its target" : target.name;
    const secret = state.check.secret || hiddenSave || hiddenCheck || (state.gmOnly && (state.plan?.sharedAction || state.plan?.objectAction || state.plan?.exposure || state.plan?.shadow || state.plan?.shadowFear || state.plan?.illusionCost)) ? { messageMode: game.user.isGM ? "gm" : "blind", rollMode: game.user.isGM ? "gmroll" : "blindroll" } : {};
    // (Follow-up audit A4, Snuff: the target's flat check — PF2e's, a d20 alone, against the card's DC.)
    if (state.check.kind === "save" && state.check.statistic === "flat") {
        const { Check, CheckModifier } = game.pf2e ?? {};
        if (!Check?.roll || !CheckModifier) throw new Error("PF2e's check roller isn't available.");
        return Check.roll(new CheckModifier(`${state.ability.name}: flat check`, { modifiers: [] }, []), { actor, type: "flat-check", ...secret, identifier, item, dc: { value: state.check.dc, label: `${state.ability.name} DC` }, options: new Set(), domains: [], traits: [], skipDialog: true });
    }
    if (state.check.kind === "save") {
        let roller = actor;
        if (state.plan?.defender) {
            const defender = await fromUuid(state.plan.defender.token);
            if (!defender?.actor || defender.actor.uuid !== state.plan.defender.actor)
                throw new Error("The controller changed. Check the defender before rolling.");
            roller = defender.actor;
        }
        const statistic = roller?.getStatistic?.(state.check.statistic);
        // (2026-10-27: a Lore it hasn't — untrained, its Intelligence modifier.)
        if (!statistic && isLore(state.check.statistic)) return untrainedLore(actor, state, identifier, item, { value: state.check.dc, label: `${state.ability.name} DC` }, secret);
        if (!statistic) throw new Error(`${target.name} has no ${statisticLabel(state.check.statistic)}${["fortitude", "reflex", "will"].includes(state.check.statistic) ? " save" : ""}.`);
        // (Batch 286: its own bonus or penalty on the save, and a save rolled twice keeping the worse — PF2e's rollTwice.)
        const saveBonus = state.check.bonus && game.pf2e?.Modifier ? [new game.pf2e.Modifier({ label: state.ability.name, modifier: state.check.bonus.value, type: state.check.bonus.type })] : [];
        // (2026-10-27: an incapacitation effect — PF2e improves the save of a creature above the effect's level: the item's, a spell's twice its
        // rank, otherwise the source's. 2026-10-29: an item PF2e has deleted since, the last dose, as a stand-in at its level — standIn.)
        return statistic.roll({ dc: { value: state.check.dc, label: `${state.ability.name} DC` }, identifier, skipDialog: true, item, origin: source, ...(saveBonus.length ? { modifiers: saveBonus } : {}), ...(state.check.misfortune ? { rollTwice: "keep-lower" } : {}), ...(() => { const options = [...new Set([...(state.check.incapacitation ? ["incapacitation"] : []), ...(state.check.traits ?? [])])].map((trait) => `item:trait:${trait}`).concat(...new Set([...(state.check.rollOptions ?? []), ...(state.plan?.saveOptions ?? [])])); return options.length ? { extraRollOptions: [...new Set(options)] } : {}; })(), ...secret });
    }
    // (2026-10-31, the feat module's spell attack cards, Rainbow Beam: PF2e's own spell attack roll from the source's best spellcasting
    // entry — an attack roll, so target options, attack notes and reactions see it — against the target's DC; else the set modifier below.)
    if (state.check.statistic === "spell-attack") {
        const entries = [...(source?.spellcasting?.contents ?? source?.spellcasting ?? [])].filter((entry) => entry?.statistic?.check?.roll);
        const best = entries.sort((a, b) => (Number(b.statistic.check.mod) || 0) - (Number(a.statistic.check.mod) || 0))[0];
        if (best && Number.isFinite(target.dc)) {
            const targetToken = target.tokenUuid ? await fromUuid(target.tokenUuid).catch(() => null) : null;
            // (PF2e works out the DC and the target's roll options from the slug and the target actor; round 63 Foundry test.)
            const targetActor = targetToken?.actor ?? actor;
            return best.statistic.check.roll({ dc: targetActor ? { slug: state.check.against } : { value: target.dc, label: `${target.name}'s ${statisticLabel(state.check.against)}` }, identifier, skipDialog: true, item, traits: [...(state.plan?.traits ?? [])], ...(targetActor ? { target: targetActor } : {}), ...secret });
        }
    }
    // (Batch 288: a check at a set modifier, Envelop's +16 or a spell attack modifier in place of Athletics: PF2e's check with that as its base.)
    if (Number.isFinite(state.check.modifier)) {
        if (!Number.isFinite(target.dc)) throw new Error(`${target.name}'s ${statisticLabel(state.check.against)} DC is unknown.`);
        const { Check, CheckModifier, Modifier } = game.pf2e ?? {};
        if (!Check?.roll || !CheckModifier || !Modifier) throw new Error("PF2e's check roller isn't available.");
        const extra = state.check.bonus ? [new Modifier({ label: state.ability.name, modifier: state.check.bonus.value, type: state.check.bonus.type })] : [];
        const check = new CheckModifier(state.ability.name, { modifiers: [] }, [new Modifier({ slug: "base", label: state.ability.name, modifier: state.check.modifier, type: "untyped" }), ...extra]);
        // (Follow-up audit, Substitute: Tossed Scraps, Bone Missile, Lob Amoeba — an attack at the printed modifier; the GM's roll dialog for its
        // multiple attack penalty, unless it neither applies nor counts; a range increment's penalty from the two tokens.)
        if (state.plan?.attackRoll) {
            const rule = state.plan.attackRoll;
            const targetToken = target.tokenUuid ? await fromUuid(target.tokenUuid).catch(() => null) : null;
            const sourceToken = state.source.tokenUuid ? await fromUuid(state.source.tokenUuid).catch(() => null) : null;
            // (Astra's review of 0895c10: both creatures checked again as it's rolled — the same tokens and actors, one scene and Level, in range.)
            if (!targetToken?.actor || targetToken.actor.uuid !== target.actorUuid || !sourceToken?.actor || sourceToken.actor.uuid !== state.source.actorUuid || sourceToken.parent?.id !== targetToken.parent?.id || !sameLevel(sourceToken, targetToken))
                throw new Error("The attacker or the target changed. Check them before rolling.");
            const range = state.plan.recipient?.within;
            if (Number.isFinite(range)) {
                const grid = gridOf(sourceToken.parent);
                if (distanceFeet(box(sourceToken, grid.size), box(targetToken, grid.size), grid) > range) throw new Error(`${target.name} is no longer within ${range} feet.`);
            }
            // (A hidden creature — when the card was posted or since —: the roll the GM's alone, its DC unnamed.)
            const hiddenNow = state.gmOnly || hiddenTokenOf(sourceToken) || hiddenTokenOf(targetToken);
            const quiet = hiddenNow ? { messageMode: "gm", rollMode: "gmroll" } : secret;
            if (rule.increment && sourceToken?.parent && targetToken) {
                const grid = gridOf(sourceToken.parent);
                const feet = distanceFeet(box(sourceToken, grid.size), box(targetToken, grid.size), grid);
                const steps = Math.max(0, Math.ceil(feet / rule.increment) - 1);
                if (steps) check.push(new Modifier({ slug: "range-penalty", label: "Range increment", modifier: -2 * steps, type: "untyped" }));
            }
            const traits = ["attack", ...(state.plan.traits ?? [])].filter((trait, index, all) => all.indexOf(trait) === index);
            return Check.roll(check, { actor: source, type: "attack-roll", identifier, item, target: targetToken?.actor ? { actor: targetToken.actor, token: targetToken } : null, dc: { value: target.dc, label: hiddenNow ? "AC" : `${target.name}'s AC` }, options: new Set(rule.strike ? ["action:strike"] : []), domains: ["attack-roll", ...(rule.strike ? ["ranged-attack-roll"] : [])], traits, skipDialog: !rule.map, ...quiet });
        }
        if (state.plan?.bodyStrike) {
            await bodyParticipants(state);
            return Check.roll(check, { actor: source, type: "attack-roll", identifier, item, dc: { value: target.dc }, options: new Set(["item:magical"]), domains: ["attack-roll"], traits: ["attack", "magical"], skipDialog: false, ...(state.gmOnly ? { messageMode: "gm" } : {}) });
        }
        return Check.roll(check, { actor: source, type: "skill-check", identifier, item, dc: { value: target.dc, label: `${dcOwner}'s ${statisticLabel(state.check.against)} DC` }, options: new Set(), domains: [], traits: [], skipDialog: true, ...secret });
    }
    const statistic = source?.getStatistic?.(state.check.statistic);
    const dcLabel = state.check.against ? `${dcOwner}'s ${statisticLabel(state.check.against)} DC` : `${state.ability.name} DC`;
    if (!statistic && isLore(state.check.statistic) && Number.isFinite(target.dc)) return untrainedLore(source, state, identifier, item, { value: target.dc, label: dcLabel }, secret);
    if (!statistic) throw new Error(`${state.source.name} has no ${statisticLabel(state.check.statistic)}.`);
    if (!Number.isFinite(target.dc)) throw new Error(`${target.name}'s ${statisticLabel(state.check.against)} DC is unknown.`);
    // (Its own bonus, batch 36: "They gain a +4 status bonus to the Athletics check".)
    const adjustment = state.plan?.gulpBonus && !toggleOn(source, "all", "gluttonous-gulp")
        ? { value: state.plan.gulpBonus, type: "circumstance" } : state.check.bonus;
    const bonus = adjustment && game.pf2e?.Modifier ? [new game.pf2e.Modifier({ label: state.ability.name, modifier: adjustment.value, type: adjustment.type })] : [];
    return statistic.roll({ dc: { value: target.dc, label: dcLabel }, identifier, skipDialog: true, item,
        ...(state.plan?.brutalDisarm ? { extraRollOptions: ["action:disarm", "brutally-disarm"] } : {}), ...(bonus.length ? { modifiers: bonus } : {}), ...secret });
}

const isLore = (slug) => /-lore$/.test(String(slug ?? "")) || slug === "lore";

// A Lore the roller hasn't (or "a Lore", any of its own): its best Lore, otherwise untrained — PF2e's check at its Intelligence modifier.
async function untrainedLore(actor, state, identifier, item, dc, secret) {
    const lores = Object.values(actor?.skills ?? {}).filter((skill) => skill?.lore);
    const best = state.check.statistic === "lore" ? lores.sort((a, b) => (b.mod ?? 0) - (a.mod ?? 0))[0] : null;
    if (best) return best.roll({ dc, identifier, skipDialog: true, item, ...secret });
    const { Check, CheckModifier, Modifier } = game.pf2e ?? {};
    if (!Check?.roll || !CheckModifier || !Modifier) throw new Error("PF2e's check roller isn't available.");
    const check = new CheckModifier(`${statisticLabel(state.check.statistic)} (untrained)`, { modifiers: [] }, [new Modifier({ slug: "int", label: "Intelligence", modifier: Number(actor?.abilities?.int?.mod) || 0, type: "ability" })]);
    return Check.roll(check, { actor, type: "skill-check", identifier, item, dc, options: new Set(), domains: [], traits: [], skipDialog: true, ...secret });
}

// A roll tagged with a card's identifier: its result, onto the card (active GM only).
export async function recordResult(message) {
    const context = message.flags?.pf2e?.context;
    // (Recheck 113: the identifier read once — the context's, or the roll's own — and that one value kept and compared.)
    const identifier = context?.identifier ?? message.rolls?.[0]?.options?.identifier ?? null;
    const id = parseIdentifier(identifier);
    if (!id) return;
    const card = game.messages.get(id.cardId);
    if (!card || !context?.outcome) return;
    const roll = message.rolls?.[0];
    // (One at a time with the card's other writes, read fresh: two saves rolled at once both stay — Astra's 2026-12-20 review.)
    return serially(card, async () => {
        const state = stateOf(card);
        if (!state || state.status !== "open") return;
        // (2026-12-20, Astra's full Ability review spec 3: a row keeps its first roll; a later roll for it counts only as PF2e's reroll of it
        // (a Hero Point, a fortune) — a second copy or a stray roll is told to the GM, not taken.)
        const row = state.targets.find((target) => target.id === id.targetId);
        // (Recheck 112: one check for them all — once it's rolled, only PF2e's reroll of that same roll is taken (every row now, the card's
        // current creatures); any other roll for it, a row gone since included, is a second check, told to the GM.)
        if (state.check?.once) {
            const shared = state.onceRoll;
            const ours = shared && shared.identifier != null && shared.identifier === identifier;
            const fresh = !shared && row;
            if (!(fresh || (ours && context.isReroll))) {
                const gms = (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id);
                try { await ChatMessage.create({ whisper: gms, content: `<p>${htmlEscape(state.ability?.name ?? "This card")} is one check for every creature${shared ? ", already rolled" : ""}; this roll (${htmlEscape(roll?.total ?? "?")}) wasn't taken${shared ? ". Reroll that roll with PF2e's reroll to change it" : " — its creature isn't on the card any more"}.</p>` }); } catch {}
                return;
            }
            const next = recordRoll(state, row?.id ?? state.targets.find((target) => target.degree)?.id, { total: roll?.total ?? null, natural: roll?.dice?.[0]?.total ?? null, degree: context.outcome });
            if (next === state) return;
            next.onceRoll = { ...next.onceRoll, identifier: shared?.identifier ?? identifier };
            // (A reroll recomputes every current row from its own DC, the row it was pressed on included.)
            if (shared) next.targets = next.targets.map((target) => (Number.isFinite(target.dc) && Number.isFinite(next.onceRoll.total) ? { ...target, total: next.onceRoll.total, natural: next.onceRoll.natural, degree: degreeFrom(next.onceRoll.total, next.onceRoll.natural, target.dc) } : target));
            await card.update({ content: cardHTML(next), [`flags.${MODULE_ID}.${FLAG}`]: next });
            if (next.mirrorId) await refreshMirror(card);
            return;
        }
        if (row?.degree && !context.isReroll) {
            const gms = (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id);
            try { await ChatMessage.create({ whisper: gms, content: `<p>${htmlEscape(row.name)} already rolled for ${htmlEscape(state.ability?.name ?? "this card")} (${htmlEscape(row.degree)}); this second roll wasn't taken. Reroll with PF2e's reroll to replace it.</p>` }); } catch { /* the note is best-effort */ }
            return;
        }
        // Native AdjustDegreeOfSuccess normally already did this. Only a remaining failure changes.
        const degree = state.plan?.brutalDisarm && context.outcome === "failure" ? "success" : context.outcome;
        const next = recordRoll(state, id.targetId, { total: roll?.total ?? null, natural: roll?.dice?.[0]?.total ?? null, degree });
        if (next !== state) await card.update({ content: cardHTML(next), [`flags.${MODULE_ID}.${FLAG}`]: next });
        if (next.mirrorId) await refreshMirror(card);
    });
}

// --- Buttons ------------------------------------------------------------------

function mayRoll(state, target) {
    if (game.user.isGM) return true;
    return state.check.kind === "save" ? owns(target.actorUuid) : owns(state.source.actorUuid);
}

function wireCard(message, html) {
    const state = stateOf(message);
    if (!state) return;
    // (A secret check's result: the GM's alone.)
    for (const element of html.querySelectorAll(game.user.isGM ? "[data-aar-player-text]" : "[data-aar-gm-text]")) element.remove();
    for (const button of html.querySelectorAll("[data-aar-action]")) {
        if (button.dataset.aarWired) continue;
        button.dataset.aarWired = "true";
        const target = state.targets.find((entry) => entry.id === button.dataset.targetId);
        const visible = button.dataset.gmOnly === "true" ? game.user.isGM : button.dataset.aarAction === "roll" ? target && mayRoll(state, target) : true;
        if (!visible) {
            button.remove();
            continue;
        }
        button.addEventListener("click", async (event) => {
            event.preventDefault();
            button.disabled = true;
            try {
                // (The card's fields: a cast's rank and DC.)
                const fields = Object.fromEntries([...(button.closest(".pf2e-aar-card")?.querySelectorAll("input[data-aar-field]") ?? [])].map((input) => [input.dataset.aarField, input.value]));
                const action = button.dataset.aarAction;
                // (Who this GM has targeted, now: the active GM resolves the card's new targets from these.)
                if (action === "targets") fields.targetUuids = [...game.user.targets].map((token) => token.document?.uuid ?? token.uuid).filter(Boolean);
                const result = action === "roll" ? await press(message, action, button.dataset.targetId, { ...button.dataset, ...fields }) : await asGM(message, action, button.dataset.targetId, { ...button.dataset, ...fields });
                // Later curse events leave the original card in place.
                if (action.startsWith("curse-") || ["move-pick", "teleport", "split-bond"].includes(action)) button.disabled = false;
                // (A roll that made no result — a closed dialog, a save that returned nothing: the button back, to roll again. Astra, 2026-12-20.)
                if (action === "roll" && !result) {
                    button.disabled = false;
                    ui.notifications?.warn?.(`${state.ability.name}: no roll was made for ${target?.name ?? "that creature"}; roll again.`);
                }
            } catch (error) {
                // (Its name once — a refusal that already starts with it isn't prefixed again.)
                ui.notifications.error(String(error.message).startsWith(`${state.ability.name}:`) ? error.message : `${state.ability.name}: ${error.message}`);
                console.error(`${MODULE_ID} |`, error);
                button.disabled = false;
            }
        });
    }
}

async function press(message, action, targetId, data = {}) {
    const state = stateOf(message);
    if (GM_ACTIONS.has(action)) {
        if (!game.user.isGM) throw new Error("Only the GM can use this control.");
        return GM_ACTIONS.get(action)(message, data);
    }
    if (action === "roll") return rollTarget(message, state.targets.find((target) => target.id === targetId));
    if (!game.user.isGM) throw new Error("Only the GM can use this control.");
    if (action === "split-bond") return splitBond(state);
    if (action === "object-exit") return exitObject(message, state, encounterOf, startRecharge);
    if (action === "move-pick") return pressMove(message, state, data, { strikeFor });
    if (action === "teleport") return pressTeleport(message, state, data);
    if (action.startsWith("curse-")) return curseEvent(state, action);
    if (action === "plague-return") return plagueReturn(message, state, targetId);
    if (action === "mode") return chooseMode(message, state, Number(data.mode));
    if (action === "cast") return castFromCard(message, state, data);
    // (Batch 142: the damage type the monster picks.)
    if (action === "damage-type") {
        if (state.status !== "open") return null;
        const next = { ...state, damageType: String(data.type) };
        return message.update({ content: cardHTML(next), [`flags.${MODULE_ID}.${FLAG}`]: next });
    }
    // Damage by the number of actions: the count the monster spent.
    if (action === "actions") {
        if (state.status !== "open") return null;
        const next = { ...state, actions: Number(data.actions) };
        return message.update({ content: cardHTML(next), [`flags.${MODULE_ID}.${FLAG}`]: next });
    }
    if (action === "roll-all") {
        // (Follow-up audit A4: one check for them all — one roll.)
        const open = state.targets.filter((entry) => !entry.degree);
        if (state.check?.once && state.onceRoll) return null;
        for (const target of state.check?.once ? open.slice(0, 1) : open) await rollTarget(message, target);
        return null;
    }
    if (action === "targets") {
        // (2026-12-20, Astra's batch-4 review: the targets of the GM who pressed it — sent with the press — not the active GM's own; ones
        // deleted since are left out, and a card already applied keeps its targets.)
        if (state.status !== "open") throw new Error("this card was already applied; its targets can't change.");
        const presser = (data.fromUser ? game.users.get(data.fromUser) : null) ?? game.user;
        // (Recheck 8: a fixed area's card refreshes from its source — the GM's targets don't replace who's in it.)
        const fromSource = ownArea(state.plan) ? await fromUuid(state.source.tokenUuid ?? "").catch(() => null) : null;
        if (ownArea(state.plan) && !fromSource) throw new Error(`${state.source.name} isn't on the scene any more, so its area can't be refreshed.`);
        // (Recheck 9, Umbral Veil: the creature its Strike hit, and no other.)
        if (state.plan?.lockTargets) throw new Error(`${state.ability.name}: this card's creatures are fixed.`);
        if (state.plan?.trigger?.nextHit) throw new Error(`${state.ability.name} is on the first creature its Strike hit; its target can't change.`);
        if (state.plan?.trigger?.followUp?.strict) throw new Error(`${state.ability.name} is on the creature its Strike hit; its target can't change.`);
        const refreshed = fromSource ? areaRecipients(state.plan, fromSource) : null;
        if (ownArea(state.plan) && !refreshed) throw new Error(`${state.source.name} isn't on a scene, so its area can't be refreshed.`);

        let tokens = refreshed ? refreshed : Array.isArray(data.targetUuids) ? (await Promise.all(data.targetUuids.map((uuid) => fromUuid(uuid).catch(() => null)))).filter((token) => token?.actor) : [...(presser.targets ?? [])];
        // (Recheck 13: each creature once, the same list checked and put on the card.)
        tokens = [...new Map(tokens.filter(Boolean).map((token) => [token?.document?.uuid ?? token?.uuid ?? token?.id, token])).values()];
        // (Recheck 37/38: a move through creatures up to a size — the list as resolved, however it came, a known bigger one refused.)
        if (state.plan?.targeting?.trample?.size) {
            const big = tokens.filter((token) => token?.actor && !fitsSize(token.actor.system?.traits?.size?.value, state.plan.targeting.trample.size));
            if (big.length) throw new Error(`${state.ability.name}: only ${state.plan.targeting.trample.size} or smaller creatures — not ${big.map((token) => token.name).join(", ")}.`);
        }
        // (Recheck 12: Ball Lightning's arcs — checked on the creatures as found now, each once: every closer one kept, only tied ones swapped in.)
        if (state.plan?.arcSwap) {
            const swap = state.plan.arcSwap;
            const ids = [...new Set(tokens.map((token) => token?.document?.uuid ?? token?.uuid).filter(Boolean))];
            const ok = ids.length === swap.count && ids.length === tokens.length && swap.keep.every((uuid) => ids.includes(uuid)) && ids.every((uuid) => swap.keep.includes(uuid) || swap.tied.includes(uuid));
            if (!ok) throw new Error(`${state.ability.name}: the arcs strike the closest creatures — only one tied at the same distance can be swapped in.`);
        }
        if (state.plan?.recipient) {
            const from = state.source.tokenUuid ? await fromUuid(state.source.tokenUuid).catch(() => null) : null;
            const refused = recipientRefusal(state.plan, state.ability.name, from, tokens);
            if (refused) throw new Error(refused);
        }
        if (state.plan?.exceptTrait) tokens = tokens.filter((token) => !(token?.actor?.system?.traits?.value ?? []).includes(state.plan.exceptTrait));
        if (state.plan?.immuneSense) tokens = tokens.filter((token) => !sensesOf(token?.actor).includes(state.plan.immuneSense));
        // (Recheck 112: a creature already immune stays off on a retarget too — the GM told.)
        const immunity = state.plan?.trigger?.immunity;
        const immunityKeyNow = immunity && !immunity.afterHeal ? immunityKey(state.plan, state.ability.name) : null;
        if (immunityKeyNow) {
            const immuneNow = tokens.filter((token) => token?.actor && isImmune(immunityFlags(token.actor), { slug: immunityKeyNow, source: immunity.against === "all" ? null : state.source.actorUuid }));
            for (const token of immuneNow) noticeImmunity({ actor: token.actor, token, blocked: state.ability.name, why: TEMPORARY });
            tokens = tokens.filter((token) => !immuneNow.includes(token));
            if (!tokens.length && !(ownArea(state.plan) && refreshed)) throw new Error("every creature you targeted is immune to it now.");
        }
        // (Recheck 90: a measured area that's empty now is saved empty — no rows, no stale rolls or owners' controls; Refresh area brings them back.)
        if (!tokens.length && !(ownArea(state.plan) && refreshed)) throw new Error(refreshed ? "nobody is in its area now." : Array.isArray(data.targetUuids) && data.targetUuids.length ? "the creatures you targeted aren't there any more." : "Target the creatures first.");
        if (state.plan?.targeting?.adjacent) {
            const from = state.source.tokenUuid ? await fromUuid(state.source.tokenUuid).catch(() => null) : null;
            if (!(tokens.length === 1 && from && adjacentTo(from, tokens[0]))) throw new Error(`${state.ability.name} is for exactly one creature adjacent to ${state.source.name}.`);
        }
        if (state.kind === "effect") {
            const sourceToken = state.source.tokenUuid ? await fromUuid(state.source.tokenUuid) : null;
            const next = { ...state, targets: createEffectCard({ plan: state.plan, ability: state.ability, source: state.source, targets: tokens.map((token) => effectTarget(token, sourceToken)) }).targets };
            return message.update({ content: cardHTML(next), [`flags.${MODULE_ID}.${FLAG}`]: next });
        }
        const kept = new Map(state.targets.map((target) => [target.tokenUuid ?? target.actorUuid, target]));
        const fresh = createCard({ plan: state.plan, ability: state.ability, source: state.source, targets: tokens.map((token) => targetEntry(token, state.check)) });
        // (New rows get new ids, so a roll still on its way for the targets before lands nowhere — Astra, 2026-12-20.)
        const generation = (Number(state.generation) || 0) + 1;
        const targets = fresh.targets.map((target) => {
            const before = kept.get(target.tokenUuid ?? target.actorUuid);
            const row = { ...target, id: `${target.id}g${generation}` };
            // (Recheck 112: one check for them all, already rolled — every row, kept or added, compared with that same roll at its DC now.
            // Recheck 113: otherwise a row's result kept only for the same creature at the same DC; a new creature on the token rolls anew.)
            if (state.onceRoll && Number.isFinite(row.dc)) return { ...row, total: state.onceRoll.total, natural: state.onceRoll.natural, degree: degreeFrom(state.onceRoll.total, state.onceRoll.natural, row.dc), shared: state.onceRoll.from };
            if (before?.degree && before.actorUuid === row.actorUuid && (before.dc ?? null) === (row.dc ?? null)) return { ...row, total: before.total, natural: before.natural, degree: before.degree };
            return row;
        });
        const next = { ...state, generation, targets };
        // (Astra's C4 recheck, Nauseating Glyphs: the GM's one pick, then fixed.)
        if (state.plan?.adjacentElseSelf && targets.length === 1) next.plan = { ...state.plan, lockTargets: true };
        delete next.mirrorId;
        // (Recheck 3: who may see it decided before anything's written — a hidden creature added, or a source that was hidden, makes it the
        // GMs' in the same write that adds the rows; the speaker unnamed for a hidden source.)
        const sourceTokenNow = state.source.tokenUuid ? await fromUuid(state.source.tokenUuid).catch(() => null) : null;
        if (hiddenTokenOf(sourceTokenNow)) next.sourceHidden = true;
        const secretNow = Boolean(next.gmOnly || next.sourceHidden || tokens.some(hiddenTokenOf));
        if (secretNow) next.gmOnly = true;
        const gmIds = (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id);
        const wasWhispered = (message.whisper?.length ?? message.whisper?.size ?? 0) > 0;
        const updated = await message.update({ content: cardHTML(next), [`flags.${MODULE_ID}.${FLAG}`]: next, ...(secretNow && !wasWhispered ? { whisper: gmIds, ...(next.sourceHidden ? { speaker: { alias: "GM" } } : {}) } : {}) });
        // (Recheck 28: the new rows checked as saved before the old companion is touched — a refused write, or one that didn't take, keeps the
        // card and its companion as they were; the GM picks again.)
        // (Read back from the message as it stands — Foundry returns nothing for an update with nothing to change.)
        const saved = stateOf(game.messages?.get?.(message.id) ?? updated ?? message);
        // (Recheck 29: row ids and their tokens, so a simultaneous write with the same ids for other creatures isn't taken for this one.)
        const ids = (card) => JSON.stringify((card?.targets ?? []).map((target) => [target.id, target.tokenUuid ?? null]));
        if (!saved || ids(saved) !== ids(next)) throw new Error("the new targets weren't saved; the card and its save rows are as they were — pick them again.");
        // (Recheck 2, spec 3: new targets, a new companion — the old one deleted (its row ids are dead anyway), the rows, owners and audience
        // worked out again for the creatures now targeted.)
        const whispered = secretNow;
        if (state.mirrorId || whispered) {
            await Promise.resolve(game.messages?.get?.(state.mirrorId)?.delete?.()).catch(() => null);
            if (whispered && next.check?.kind === "save") {
                const sourceToken = state.source.tokenUuid ? await fromUuid(state.source.tokenUuid).catch(() => null) : null;
                const gms = (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id);
                await postSaveMirror(game.messages?.get?.(message.id) ?? updated ?? message, saved, tokens, gms, Boolean(saved.sourceHidden)).catch((error) => console.warn(`${MODULE_ID} | save mirror`, error));
            }
        }
        return updated;
    }
    if (action === "apply") return applyCard(message);
    if (action === "stage") return postPendingStages(message, state);
    return null;
}

// The way the GM picked: the card becomes that way's card, for the same targets; a way to resolve by hand starts the
// ability's recharge now (an automated way's starts on Apply).
// (Follow-up audit C1) A way's history on its ability: Cherub's Arrow "can never pick the same effect twice in a row" (noRepeat "use"); Eye Ray
// "cannot use the same effect in consecutive rounds" (noRepeat "round": refused only when the last pick was in the encounter's round before this
// one) and "Once the retriever has used all four options, the eye ray Strike can't be used for 1d4 rounds" (cycle: its recharge started, the
// count begun again). Kept on the ability's item (flags[MODULE_ID].modeHistory), and in memory when that write fails.
const modeHistories = new Map();
let historyStamp = 0;
// (Recheck C1: the newer of the item's flag and this client's own copy — a flag write that failed or was refused leaves the copy newer.)
function readHistory(item, key) {
    const flagged = item?.getFlag?.(MODULE_ID, "modeHistory") ?? item?.flags?.[MODULE_ID]?.modeHistory ?? null;
    const kept = modeHistories.get(key) ?? null;
    return (Number(kept?.at) || 0) >= (Number(flagged?.at) || 0) ? kept ?? flagged ?? {} : flagged;
}
// (Recheck C1: why this way can't be picked now, from the record, writing nothing.)
function historyRefusal(state, mode, record, round) {
    const { noRepeat } = state.history;
    if (noRepeat === "use" && record.last === mode.name) return `${state.ability.name} can't pick ${mode.name} twice in a row — pick another.`;
    // (Recheck C1: every option used in the creature's round before, not just the last one picked.)
    if (noRepeat === "round" && round && (record.rounds?.[round.combat]?.[round.round - 1] ?? []).includes(mode.name)) return `${state.ability.name} used ${mode.name} last round — pick another.`;
    return null;
}
// (Recheck C1: written only once the way's card is there — a refused or failed card spends nothing; this client's copy first, then the flag.)
async function commitHistory(state, mode, item, key, record, round, encounter) {
    const { cycle } = state.history;
    let used = [...new Set([...(record.used ?? []), mode.name])];
    const lines = [];
    if (cycle?.count && used.length >= cycle.count) {
        used = [];
        // (Recheck C1: the rest counted in the creature's own encounter, not the one being viewed.)
        if (cycle.recharge) lines.push(await startRecharge({ actor: item.actor, item, formula: cycle.recharge, tokenUuid: state.source.tokenUuid, encounter: encounter ?? null }).catch(() => `${state.ability.name}: all its options used — it can't be used for ${cycle.recharge} rounds; mark it by hand.`));
    }
    const rounds = {};
    if (round) {
        const kept = Object.fromEntries(Object.entries(record.rounds?.[round.combat] ?? {}).filter(([at]) => Number(at) >= round.round - 1));
        rounds[round.combat] = { ...kept, [round.round]: [...new Set([...(kept[round.round] ?? []), mode.name])] };
    }
    const next = { at: Date.now() * 1000 + (++historyStamp % 1000), last: mode.name, rounds, used };
    modeHistories.set(key, next);
    if (item.setFlag) await Promise.resolve(item.setFlag(MODULE_ID, "modeHistory", next)).catch(() => null);
    if (lines.length) await noteToGM(item.actor, null, lines.filter((line) => typeof line === "string" && line)).catch(() => null);
}
async function chooseMode(message, state, index) {
    const mode = state?.kind === "modes" && state.status === "choose" ? state.modes[index] : null;
    if (!mode) return null;
    const name = `${state.ability.name} (${mode.name})`;
    // (Astra's review, Paint: a way with a cost of its own — every bloodied claw, two or more — the GM confirms it as it's chosen.)
    if (mode.plan?.confirm && !(await gmConfirms(state.ability.name, mode.plan.confirm))) return null;
    // (Batch 274: every way in turn — Dragonspeech's Words, each on its own ally: each way's own card (the creature's own ability by that name,
    // when it has one), on the targets of the moment; the card stays until each is used.)
    if (state.all) {
        if ((state.used ?? []).includes(index)) return null;
        const item = state.ability.uuid ? await fromUuid(state.ability.uuid).catch(() => null) : null;
        const token = state.source.tokenUuid ? await fromUuid(state.source.tokenUuid).catch(() => null) : null;
        const own = item?.actor?.items?.find?.((entry) => entry.name === mode.name && entry.id !== item.id) ?? null;
        if (item && mode.plan) await playAbility(own ?? item, mode.plan, token);
        // (Batch 275: ways in groups, Choose Weakness's damage and resistance — one from each: the others of its group go with it.)
        const used = [...new Set([...(state.used ?? []), index, ...(mode.group ? state.modes.flatMap((entry, at) => (entry.group === mode.group ? [at] : [])) : [])])];
        const next = { ...state, used, status: used.length >= state.modes.length ? "chosen" : "choose", results: [...state.results, ...(mode.plan ? [`${name}.`] : [`${name}: resolve it by hand.`, ...(mode.notes ?? [])])] };
        return message.update({ content: cardHTML(next), [`flags.${MODULE_ID}.${FLAG}`]: next });
    }
    // (Recheck C1: ways with a history — checked before anything, one pick at a time per ability, spent only once the way's card is there.)
    if (state.history) {
        const item = state.ability.uuid ? await fromUuid(state.ability.uuid).catch(() => null) : null;
        if (!item) throw new Error(`${state.ability.name} isn't on ${state.source.name} any more — nothing was picked.`);
        const key = state.ability.uuid;
        return serially(`mode-history:${key}`, async () => {
            const source = state.source.tokenUuid ? await fromUuid(state.source.tokenUuid).catch(() => null) : null;
            const encounter = source ? encounterOf(source) : null;
            const round = encounter?.started ? { combat: encounter.id, round: Number(encounter.round) } : null;
            const record = readHistory(item, key) ?? {};
            const refused = historyRefusal(state, mode, record, round);
            if (refused) throw new Error(refused);
            // (Recheck C1 3: spent by what the card is now, read back — a picker that became its way's card counts once, even when an error
            // followed the write; one left as it was stays to pick again, whatever came back.)
            let result = null, failure = null;
            try { result = await deliverMode(message, state, mode, name); } catch (error) { failure = error; }
            const now = stateOf(game.messages?.get?.(message.id) ?? message);
            const landed = Boolean(now) && !(now.kind === "modes" && now.status === "choose");
            if (landed) await commitHistory(state, mode, item, key, record, round, encounter);
            if (failure) throw failure;
            if (!landed) throw new Error(`${name} wasn't saved; nothing was posted — pick it again.`);
            return result;
        });
    }
    return deliverMode(message, state, mode, name);
}

// (Recheck C1: the creatures a way is for, checked as it's picked — its count and range — whatever kind of way it is.)
async function wayRecipients(state, mode) {
    if (!mode.plan?.recipient) return;
    const source = state.source.tokenUuid ? await fromUuid(state.source.tokenUuid).catch(() => null) : null;
    const chosen = (await Promise.all(state.targets.map((target) => (target.tokenUuid ? fromUuid(target.tokenUuid).catch(() => null) : null)))).filter(Boolean);
    const refused = !source ? `${state.source.name} isn't on the scene any more.` : recipientRefusal(mode.plan, state.ability.name, source, chosen);
    if (refused) throw new Error(`${refused} Pick again once it is.`);
}

// (Recheck C1, the arrows: "On a critical hit, the target gets a result one degree worse" / "–2 penalty to the saving throw" — asked once, as the
// way is picked; a yes, the save rolled at –2 (PF2e's own modifier) or its degree one worse at Apply.)
async function criticalAnswer(state) {
    if (!state.critical) return null;
    const DialogV2 = globalThis.foundry?.applications?.api?.DialogV2;
    if (!DialogV2?.confirm) throw new Error(`${state.ability.name}: there's no dialog to ask whether the arrow was a critical hit — resolve it by hand.`);
    const yes = await DialogV2.confirm({ window: { title: state.ability.name }, content: `<p>${htmlEscape(state.critical.question)}</p>` }).catch(() => false);
    return Boolean(yes);
}
function withCritical(plan, critical, yes) {
    if (!critical || !plan?.resolution) return plan;
    const resolution = { ...plan.resolution };
    delete resolution.degreeAdjustment;
    delete resolution.attackAdjustment;
    if (yes && critical.penalty) resolution.check = { ...resolution.check, bonus: { value: -Math.abs(critical.penalty), type: "untyped" } };
    if (yes && critical.worse) resolution.degreeAdjustment = { predicate: { kind: "gm-confirmed", question: critical.question }, map: { criticalSuccess: "success", success: "failure", failure: "criticalFailure", criticalFailure: "criticalFailure" } };
    const said = yes ? (critical.penalty ? `A critical hit: –${Math.abs(critical.penalty)} to the save.` : "A critical hit: its save one degree worse.") : "Not a critical hit.";
    return { ...plan, resolution, ...(yes ? { criticalHit: critical.penalty ? { penalty: -Math.abs(critical.penalty) } : { worse: true } } : {}), notes: [...(plan.notes ?? []), said] };
}

// (Recheck C1 2, Eye Ray: still that hit — its creature's own token and actor, the source's own token and actor, the same turn — for every way,
// checked before anything is spent; the tokens found, for the card's audience.)
async function hitStillHolds(state) {
    const hit = state.hit;
    const sourceDoc = state.source.tokenUuid ? await fromUuid(state.source.tokenUuid).catch(() => null) : null;
    const sourceToken = sourceDoc?.object ?? sourceDoc;
    if (!sourceToken?.actor || sourceToken.actor.uuid !== state.source.actorUuid) throw new Error(`${state.ability.name}: ${state.source.name} isn't on the scene as that creature any more — nothing was picked.`);
    if (!sameTurn(hit.turn, sourceToken)) throw new Error(`${state.ability.name}: that ${hit.strike} hit was on an earlier turn — nothing was picked.`);
    const victimDoc = hit.tokenUuid ? await fromUuid(hit.tokenUuid).catch(() => null) : null;
    const victim = victimDoc?.object ?? victimDoc;
    if (!victim?.actor || victim.actor.uuid !== hit.actorUuid) throw new Error(`${state.ability.name}: the creature its ${hit.strike} Strike hit isn't there as that creature any more — nothing was picked.`);
    return { sourceToken, victim, victimDoc };
}

// (Recheck C1, Eye Ray: a way's damage on the creature that Strike hit, by its degree — the Strike already rolled. Recheck C1 2: the picker
// itself becomes that card, read back — one card for one hit; a refused write leaves the picker to pick again — in the audience its tokens
// give now.)
async function hitWayCard(message, state, mode, name, { victim, victimDoc }) {
    const hit = state.hit;
    const rider = activityRider(mode.plan, { strikeType: null, targetProne: Boolean(victim.actor.hasCondition?.("prone")), targetTraits: [...(victim.actor.traits ?? [])] });
    if (!rider?.plan) throw new Error(`${name}: nothing to apply.`);
    const plan = { ...rider.plan, lockTargets: true, source: { ...(rider.plan.source ?? {}), name } };
    const made = createCard({ plan, ability: { name, uuid: state.ability.uuid }, source: state.source, targets: [{ actorUuid: hit.actorUuid, tokenUuid: hit.tokenUuid, name: hit.name, dc: hit.dc }], rider: { strikeName: hit.strike, cost: "activity" }, warning: [state.warning, ...(mode.plan.notes ?? [])].filter(Boolean).join(" ") || null });
    if (!made) throw new Error(`${name}: nothing to apply.`);
    const rolled = recordRoll(made, made.targets[0].id, { total: hit.total, natural: hit.natural, degree: hit.outcome });
    const privacy = await castPrivacy(state, [victimDoc ?? victim]);
    const next = castMarked(rolled, privacy);
    const updated = await message.update({ content: cardHTML(next), [`flags.${MODULE_ID}.${FLAG}`]: next, ...castAudience(privacy) });
    const saved = stateOf(game.messages?.get?.(message.id) ?? updated ?? message);
    if (saved?.kind !== "resolve" || saved.targets?.[0]?.tokenUuid !== hit.tokenUuid) throw new Error(`${name} wasn't saved; nothing was posted — pick it again.`);
    return updated ?? message;
}

async function deliverMode(message, state, mode, name) {
    const held = state.hit ? await hitStillHolds(state) : null;
    if (held && mode.plan?.builtin === "strike-activity") return hitWayCard(message, state, mode, name, held);
    if (!mode.plan) {
        // (Batch 273: with what that way does, in words.)
        const lines = [`${name}: resolve it by hand.`, ...(mode.notes ?? [])];
        const item = state.ability.uuid ? await fromUuid(state.ability.uuid).catch(() => null) : null;
        const formula = item ? rechargeFormula(item) : null;
        if (item && formula) lines.push(await startRecharge({ actor: item.actor, item, formula, tokenUuid: state.source.tokenUuid }));
        const next = { ...state, status: "chosen", results: lines };
        return message.update({ content: cardHTML(next), [`flags.${MODULE_ID}.${FLAG}`]: next });
    }
    // (Batch 273: a way that's a builtin — played as the ability itself would be; the card says which.)
    if (mode.plan.builtin && mode.plan.builtin !== "cast-spell") {
        const item = state.ability.uuid ? await fromUuid(state.ability.uuid).catch(() => null) : null;
        const token = state.source.tokenUuid ? await fromUuid(state.source.tokenUuid).catch(() => null) : null;
        if (item) await playAbility(item, mode.plan, token);
        const next = { ...state, status: "chosen", results: [`${name}.`] };
        return message.update({ content: cardHTML(next), [`flags.${MODULE_ID}.${FLAG}`]: next });
    }
    // (Batch 179: a way that casts a spell — its cast card, at the ability's rank and DC.)
    if (mode.plan.builtin === "cast-spell") {
        await wayRecipients(state, mode);
        const item = state.ability.uuid ? await fromUuid(state.ability.uuid).catch(() => null) : null;
        const spell = mode.plan.spell?.uuid ? await fromUuid(mode.plan.spell.uuid).catch(() => null) : null;
        const next = createCastCard({ plan: mode.plan, ability: { name, uuid: state.ability.uuid }, source: state.source, spell: spell ? { uuid: mode.plan.spell.uuid, name: spell.name } : null, rank: mode.plan.rank ?? (spell && item ? defaultRank(spell, item.actor) : null), dc: mode.plan.dc ?? (item ? spellDC(item.actor) : null), warning: [state.warning, state.hit ? `At ${state.hit.name}, the creature its ${state.hit.strike} Strike hit — target only it when you cast.` : null].filter(Boolean).join(" ") || null });
        // (Recheck C1, Eye Ray's Petrification: the creature that Strike hit named on its cast card.)
        // (Recheck 25/26: a way picked on a card whose source is hidden — now or before — or that is the GMs' keeps that through to the spell's
        // own post; source anonymity and the GMs' audience apart.)
        // (Recheck C1 2: Eye Ray's Petrification — the creature hit, hidden, makes it the GMs' in the same write that names it.)
        const privacy = await castPrivacy(state, held ? [held.victimDoc ?? held.victim] : []);
        const kept = castMarked(next, privacy);
        return message.update({ content: cardHTML(kept), [`flags.${MODULE_ID}.${FLAG}`]: kept, ...castAudience(privacy) });
    }
    // (Recheck 13, Heat Beam outside an encounter: its creature checked again as the way is picked — where things stand now.)
    await wayRecipients(state, mode);
    if (state.critical && mode.plan.resolution) mode = { ...mode, plan: withCritical(mode.plan, state.critical, await criticalAnswer(state)) };
    const check = cardCheck(mode.plan);
    // (Recheck 33: a way whose area the printed text fixes — the swarm's space — takes who's in it now, not the picker's targets; no source on the
    // scene, the GM adjudicates.)
    let picked = state.targets;
    let inside = null;
    if (mode.plan.targeting?.inSpace || mode.plan.targeting?.around) {
        const source = state.source.tokenUuid ? await fromUuid(state.source.tokenUuid).catch(() => null) : null;
        inside = source ? areaRecipients(mode.plan, source) : null;
        if (!inside) throw new Error(`${state.source.name}'s space can't be read (its token isn't on the scene) — the GM decides who's in it.`);
        picked = inside.map((token) => ({ id: foundry?.utils?.randomID?.() ?? `t${Math.random().toString(36).slice(2, 10)}`, actorUuid: token.actor?.uuid, tokenUuid: (token.document ?? token).uuid, name: token.name ?? token.actor?.name }));
    }
    const targets = [];
    for (const target of picked) {
        const actor = await fromUuid(target.actorUuid).catch(() => null);
        targets.push({ ...target, dc: check?.kind === "check" ? (check.levelDC ? levelDCOf(actor?.level, check.levelDC.adjustment) : !check.against && Number.isFinite(check.dc) ? check.dc : actor?.getStatistic?.(check.against)?.dc?.value ?? null) : null });
    }
    // (Recheck 33: the way's own notes on its card.)
    const next = createCard({ plan: mode.plan, ability: { name, uuid: state.ability.uuid }, source: state.source, targets, warning: [state.warning, ...(mode.plan.notes ?? [])].filter(Boolean).join(" ") || null });
    // (First save review: the picker's privacy carried to the way's card; a GMs' save card with players' visible creatures gets their companion.)
    // (Recheck 34: the source and its creatures checked again as the way is picked — a source hidden since the picker, or a hidden creature in
    // its space, makes it the GMs', unnamed, in the same write; secrecy from before is kept.)
    const tokens = inside ?? (await Promise.all(next.targets.map((target) => (target.tokenUuid ? fromUuid(target.tokenUuid).catch(() => null) : null)))).filter(Boolean);
    const privacy = await castPrivacy(state, tokens);
    if (privacy.gmOnly) next.gmOnly = true;
    if (privacy.sourceHidden) next.sourceHidden = true;
    const updated = await message.update({ content: cardHTML(next), [`flags.${MODULE_ID}.${FLAG}`]: next, ...castAudience(privacy) });
    // (Recheck 34: the way's card read back before anything follows from it — a refused write leaves the picker as it was, and nothing posted.)
    const saved = stateOf(game.messages?.get?.(message.id) ?? updated ?? message);
    const rows = (state) => (state?.targets ?? []).map((target) => `${target.id}|${target.tokenUuid ?? ""}`).join();
    if (saved?.kind !== "resolve" || rows(saved) !== rows(next)) throw new Error(`${name} wasn't saved; nothing was posted — pick it again.`);
    if (next.gmOnly && next.check?.kind === "save") {
        const tokens = (await Promise.all(next.targets.map((target) => (target.tokenUuid ? fromUuid(target.tokenUuid).catch(() => null) : null)))).filter(Boolean);
        const gms = (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id);
        await postSaveMirror(game.messages?.get?.(message.id) ?? message, next, tokens, gms, Boolean(next.sourceHidden)).catch((error) => console.warn(`${MODULE_ID} | save mirror`, error));
    }
    return updated;
}

// --- Apply ----------------------------------------------------------------------

const instanceFormula = (instance) => [...(instance.dice ?? []).map((term) => `${term.factor && term.factor !== 1 ? `${term.factor}*` : ""}${term.count}d${term.die}`), instance.constant ? String(instance.constant) : null].filter(Boolean).join(" + ") || "0";

// (2026-12-20, Astra's review: a card applied but not recorded — its final write failed — is kept here, so pressing Apply again writes
// the record and never applies it a second time.)
const UNRECORDED = new Map();
// (2026-12-20, Astra's full Ability review spec 2: one Apply at a time per card on this client, the card read again inside; the claim read
// back before anything is done; a resolution that fails before anything is applied reopens the card; the final record read back before the
// applied hook runs.)
const applyJobs = new Map();
function applyCard(message) {
    // (Recheck 7, Medic!: uses healing then granting an immunity are applied one at a time across cards, so a second card sees the first's immunity.)
    const plan = stateOf(message)?.plan;
    const key = plan?.trigger?.immunity?.afterHeal ? `immune:${immunityKey(plan, stateOf(message)?.ability?.name)}` : message.id ?? message;
    const run = (applyJobs.get(key) ?? Promise.resolve()).catch(() => {}).then(() => applyCardNow(game.messages?.get?.(message.id) ?? message));
    applyJobs.set(key, run);
    run.finally(() => { if (applyJobs.get(key) === run) applyJobs.delete(key); }).catch(() => {});
    return run;
}
// A creature the card's degrees make, beside or in place of each such target; its maker's side, its time "until dismissed". Lines for the card.
// (Astra's review of 0895c10: the maker, the target and its Level checked just before; Wake the Dead's corpse still dead; a cap counted over
// every scene and the GM's to keep — nothing of theirs deleted; each spawn tagged and read back, so a throw after placing isn't a second one.)
async function spawnFrom(state) {
    const spawn = state.plan.spawn;
    const recipients = state.targets.filter((entry) => spawn.degrees.includes(entry.degree));
    if (!recipients.length) return [];
    const item = state.ability.uuid ? await fromUuid(state.ability.uuid).catch(() => null) : null;
    const maker = state.source.tokenUuid ? await fromUuid(state.source.tokenUuid).catch(() => null) : null;
    if (!item || !maker?.parent || maker.actor?.uuid !== state.source.actorUuid) return [`${spawn.name} wasn't placed because the ability or its maker could no longer be verified.`];
    const lines = [];
    const tagged = (tag) => (maker.parent.tokens?.contents ?? [...(maker.parent.tokens ?? [])]).some((each) => each.actor?.flags?.[MODULE_ID]?.conjured?.tag === tag);
    // (Astra's recheck of cc18f10: whether it may still rise or land — the corpse dead, within its reach and on its Level for Wake the Dead; the
    // target on its maker's Level for a lob — told apart from a placement that failed.)
    const eligible = (nowMaker, nowAnchor, target) => {
        if (!nowMaker?.parent || nowMaker.actor?.uuid !== state.source.actorUuid || nowAnchor?.actor?.uuid !== target.actorUuid || nowAnchor.parent?.id !== nowMaker.parent.id || !sameLevel(nowMaker, nowAnchor)) return false;
        if (spawn.at !== "target") return true;
        if (!nowAnchor.actor.isDead) return false;
        const within = state.plan.recipient?.within;
        if (!Number.isFinite(within)) return true;
        const grid = gridOf(nowMaker.parent);
        return distanceFeet(box(nowMaker, grid.size), box(nowAnchor, grid.size), grid) <= within;
    };
    for (const target of recipients) {
        const anchor = target.tokenUuid ? await fromUuid(target.tokenUuid).catch(() => null) : null;
        if (!eligible(maker, anchor, target)) { lines.push(spawn.at === "target" ? `${target.name} can't rise now (not dead, moved away or changed): no ${spawn.name}.` : `${target.name} changed or left: place ${spawn.name} by hand if it still lands.`); continue; }
        if (Number.isFinite(spawn.max)) {
            const held = (game.actors?.contents ?? [...(game.actors ?? [])]).filter((each) => each.flags?.[MODULE_ID]?.conjured?.itemUuid === item.uuid && !each.isDead).length;
            if (held >= spawn.max && !(await gmConfirms(item.name, `It already controls ${held} (at most ${spawn.max}). Place another anyway? Release one yourself.`))) { lines.push(`${spawn.name} not placed: it controls ${held} already.`); continue; }
        }
        const tag = `${state.applicationId ?? "card"}:${target.id}:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
        let refusedLate = false;
        const ready = async () => {
            const [nowMaker, nowAnchor] = await Promise.all([maker.uuid, anchor.uuid].map((uuid) => fromUuid(uuid).catch(() => null)));
            if (!eligible(nowMaker, nowAnchor, target)) { refusedLate = true; return false; }
            return nowAnchor;
        };
        const made = await conjureNow({ item, token: maker, plan: { tag, ready, quietRefusal: true, creatures: [{ name: spawn.name, count: 1, from: { uuid: spawn.uuid }, initiative: spawn.initiative ?? null }], lasts: null, besideToken: anchor, ...(spawn.at === "target" ? { at: "anchor" } : { adjacentOnly: true }), notes: [] } }).catch((error) => { console.warn(`${MODULE_ID} | spawn`, error); return null; });
        const placed = made?.length || tagged(tag);
        if (placed) lines.push(spawn.at === "target" ? `${spawn.name} placed where ${target.name} lay. Remove or hide the corpse's token.` : `${spawn.name} placed beside ${target.name}.`);
        else if (refusedLate) lines.push(spawn.at === "target" ? `${target.name} can't rise now (not dead, moved away or changed): no ${spawn.name}.` : `${target.name} changed or left before ${spawn.name} landed: place it by hand if it still lands.`);
        else lines.push(`${spawn.name} couldn't be placed for ${target.name}: place it by hand.`);
    }
    return lines;
}

async function applyCardNow(message) {
    const key = message.id ?? message;
    if (stateOf(message)?.status === "applying") {
        const pending = UNRECORDED.get(key);
        if (!pending) throw new Error("this card was being applied and was interrupted. Check its targets by hand; it won't apply again.");
        // (Recheck spec 2: the receipt read back before the record's dropped and the hook runs; a failed write keeps it pending.)
        await Promise.resolve(message.update({ content: cardHTML(pending.next), [`flags.${MODULE_ID}.${FLAG}`]: pending.next })).catch(() => null);
        if (stateOf(game.messages?.get?.(message.id) ?? message)?.status !== "applied") throw new Error("applied, but the card still couldn't be updated. Press Apply again to record it; nothing is applied twice.");
        UNRECORDED.delete(key);
        Hooks.callAll(`${MODULE_ID}.applied`, pending.hook);
        if (pending.next?.mirrorId) await refreshMirror(game.messages?.get?.(message.id) ?? message).catch(() => null);
        return null;
    }
    const state = stateOf(message);
    if (!state || state.status !== "open") return null;
    if (state.kind !== "effect" && !state.targets.length) throw new Error(ownArea(state.plan) ? "nobody is in its area now; nothing was applied. Press Refresh area after creatures move in." : "this card has no targets; nothing was applied.");
    if (state.kind !== "effect" && !allRolled(state)) throw new Error("Not every target has rolled yet.");
    if (state.plan?.bodyStrike) await bodyParticipants(state);
    // (Recheck 37: on the creature it holds — still held, not by another, before anything's applied.)
    if (state.plan?.targeting?.held || state.plan?.heldBinding) {
        const holder = state.source.tokenUuid ? await fromUuid(state.source.tokenUuid).catch(() => null) : null;
        for (const target of state.targets) {
            const token = target.tokenUuid ? await fromUuid(target.tokenUuid).catch(() => null) : null;
            if (!(holder && token && heldStill(holder, token, state.plan.heldBinding))) throw new Error(`${target.name} isn't held by ${state.source.name} as it was (freed, or held anew); nothing was applied.`);
        }
    }
    // (Recheck 82: every locked row still its creature before the card is claimed — otherwise refused, the card left open to apply once it is.)
    // (Recheck 113: every rolled row too, on any card — a token given another creature since its roll needs that creature's own roll first.)
    {
        for (const target of state.targets.filter((entry) => rowBound(state, entry))) {
            const token = target.tokenUuid ? await Promise.resolve(fromUuid(target.tokenUuid)).catch(() => null) : null;
            if (state.plan?.previous && !token?.actor) throw new Error("The struck creature is gone. Nothing was applied.");
            if (token?.actor && target.actorUuid && token.actor.uuid !== target.actorUuid) throw new Error(`${target.name}'s token is now another creature${state.plan?.lockTargets ? "" : ` — ${ownArea(state.plan) ? "Refresh area" : "Use my targets"} to roll for it`}; nothing was applied.`);
        }
    }
    const core = game.modules.get(CORE_ID)?.api;
    if (!core) throw new Error("The resolution core isn't active.");
    const caster = { id: "source" };
    const wrappers = state.targets.map((target) => ({ id: target.id }));
    // Allies (an effect card's): on the user's side, as the card recorded.
    const allied = (wrapper) => wrapper?.id === "source" || Boolean(state.targets.find((target) => target.id === wrapper?.id)?.allied);
    // (A spell's rank, for its heightened damage: a hazard's spell.)
    const context = { caster, targets: wrappers, id: (c) => c.id, statistic: () => ({ modifier: 0, dc: 10 }), allied, ...(Number.isFinite(state.actions) ? { actions: state.actions } : {}), ...(Number.isFinite(state.castRank) ? { castRank: state.castRank } : {}) };
    const rolled = [];
    const io = {
        roll: (_statistic, options) => {
            const who = options?.target ?? options?.actor;
            const target = state.targets.find((entry) => entry.id === who?.id);
            return { degree: target?.degree ?? "failure", total: target?.total ?? null, natural: target?.natural ?? null };
        },
        damage: async (instance) => {
            const formula = instanceFormula(instance);
            const roll = await new Roll(formula).evaluate();
            rolled.push(`${formula}${instance.type ? ` ${instance.type}` : ""} = ${roll.total}`);
            return roll.total;
        },
        // (Batch 142: the GM's damage type on the card.)
        // (Recheck C1: the arrow's critical hit, answered once when its way was picked.)
        choose: (decision) => {
            if (decision?.id === "caster-choice:damage-type") return state.damageType ?? undefined;
            if (String(decision?.id ?? "").startsWith("degree-adjustment:") && state.plan?.criticalHit?.worse) return true;
            if (String(decision?.id ?? "").startsWith("attack-adjustment:") && state.plan?.criticalHit?.penalty) return state.plan.criticalHit.penalty;
            return undefined;
        }
    };
    // (Taken before anything is written: a second press, from another view or after an error, finds it taken and applies nothing.)
    await message.update({ [`flags.${MODULE_ID}.${FLAG}`]: { ...state, status: "applying" } });
    if (stateOf(game.messages?.get?.(message.id) ?? message)?.status !== "applying") throw new Error("the card couldn't be claimed, so nothing was applied.");
    let resolved;
    try { resolved = await core.registry.resolve(state.plan, context, io); }
    catch (error) {
        // (Nothing applied yet: open again.)
        await message.update({ [`flags.${MODULE_ID}.${FLAG}`]: { ...state, status: "open" } }).catch(() => null);
        throw error;
    }
    // (2026-12-20: a plan whose conditions are only for some traits needs a core that keeps onlyTraits on its changes; an older one would give
    // every creature every condition — refused, the card left open.)
    const traitGated = Object.values(state.plan?.resolution?.outcomes ?? {}).some((row) => (row?.effects ?? []).some((effect) => effect?.onlyTraits?.length));
    if (traitGated && resolved.changes.some((change) => change.op === "condition" && !change.onlyTraits)) {
        await message.update({ [`flags.${MODULE_ID}.${FLAG}`]: { ...state, status: "open" } }).catch(() => null);
        throw new Error("this card's results depend on each creature's traits, which needs a newer PF2e Resolution Core; nothing was applied.");
    }
    // (2026-10-27: a part immunity — the conditions its targets are already immune to left out, the rest as rolled.)
    const parts = partImmunities(state.plan, state.ability.name);
    const immune = new Map();
    for (const target of parts.length ? state.targets : []) {
        const { actor } = await targetOf(state, target.id);
        const held = parts.filter((part) => actor && partImmuneTo(immunityFlags(actor), part, state.source.actorUuid)).map((part) => part.condition);
        if (held.length) immune.set(target.id, new Set(held));
    }
    const { kept: keptParts, dropped } = dropImmuneParts(resolved.changes, immune);
    // (Recheck 112: a card older than an immunity — the creature made immune since it was posted or retargeted — gets nothing from it.)
    const whole = state.plan?.trigger?.immunity;
    const wholeKey = whole && !whole.afterHeal ? immunityKey(state.plan, state.ability.name) : null;
    const immuneRows = new Set();
    for (const target of wholeKey ? state.targets : []) {
        const { actor } = await targetOf(state, target.id).catch(() => ({}));
        if (actor && isImmune(immunityFlags(actor), { slug: wholeKey, source: whole.against === "all" ? null : state.source.actorUuid })) immuneRows.add(target.id);
    }
    const kept = keptParts.filter((change) => !immuneRows.has(change.target));
    const result = { ...resolved, changes: kept };
    // (A heal's roll, "Ease the Burden": not "Damage rolled"; 2026-10-30 feat module Foundry test. Only when nothing else rolls damage.)
    const resolutionText = JSON.stringify(state.plan?.resolution ?? {});
    const healsOnly = resolutionText.includes('"kind":"heal"') && !/"mode":"(?:shared|formulas)"/.test(resolutionText);
    // (Temporary Hit Points with no damage, Competitive Eater's: "Temporary Hit Points rolled"; 2026-10-31 feat module Foundry test.)
    const tempOnly = !healsOnly && resolutionText.includes('"kind":"temp-hp"') && !/"mode":"(?:shared|formulas)"/.test(resolutionText);
    const label = healsOnly ? "Healing rolled" : tempOnly ? "Temporary Hit Points rolled" : "Damage rolled";
    const lines = rolled.map((line) => `${label}: ${healsOnly || tempOnly ? line.replace(/ untyped(?= =)/, "") : line}`);
    for (const target of state.targets.filter((entry) => immuneRows.has(entry.id))) lines.push(`${target.name} is already immune to ${state.ability.name}: nothing applied to it.`);
    // (2026-10-27: "Drained 1d4" — rolled for each creature now, so the card's lines carry the value.)
    for (const [index, change] of result.changes.entries()) {
        if (!rollsValue(change)) continue;
        const { target, actor } = await targetOf(state, change.target);
        result.changes[index] = await withRolledValue(change, state, target?.name, actor);
        lines.push(`${target?.name ?? "A creature"}'s ${change.slug} rolled ${change.valueRoll}: ${result.changes[index].value}`);
    }
    for (const { target, slug } of dropped) {
        lines.push(`${state.targets.find((entry) => entry.id === target)?.name ?? "A creature"} ${partWords(parts.find((part) => part.condition === slug), state.ability.name)}`);
        // (2026-11-11: the GM told, the core's immunity notice.)
        const { target: entry, actor } = await targetOf(state, target);
        noticeImmunity({ actor, target: entry?.name ?? null, blocked: slug, why: TEMPORARY, source: state.ability.name });
    }
    // (2026-12-20, Astra's review: the card's lines and what follows from them — Fast Swallow, a Grab's Strike, other modules' hooks — come
    // from the changes that were written: a creature that isn't there any more, or a write that failed, is said so and left out.)
    const done = [];
    const missingNamed = new Set();
    const swappedTargets = new Set();
    const traitNoted = new Set();
    const stages = new Map();
    // (Pilot, Destructive Croak: "Any creature with the frightened condition takes additional sonic damage equal to twice the value of its
    // frightened condition" — each creature's own, from its condition as it is now.)
    for (const target of state.targets) {
        const extra = target.degree ? state.plan?.resolution?.outcomes?.[target.degree]?.extraByCondition : null;
        if (!extra) continue;
        const { actor } = await targetOf(state, target.id);
        const value = Number(actor?.getCondition?.(extra.slug)?.value ?? actor?.itemTypes?.condition?.find?.((condition) => condition.slug === extra.slug)?.value ?? 0) || 0;
        if (!(value > 0)) continue;
        // (Recheck 8: added to its own sonic, one hit through resistance and weakness — not a second.)
        const own = result.changes.find((change) => change.op === "damage" && change.target === target.id && change.instances?.some((instance) => instance.type === extra.type && !instance.category));
        const instance = own?.instances.find((entry) => entry.type === extra.type && !entry.category);
        if (instance) instance.amount += extra.times * value;
        else result.changes.push({ op: "damage", target: target.id, instances: [{ type: extra.type, category: null, amount: extra.times * value }] });
    }
    // (Recheck 49, Freezing Blood: "a creature that takes cold damage in this way is Slowed" — its damage first; the condition only where Hit Points
    // or temporary Hit Points were lost to it.)
    const ifHurt = new Set(state.plan?.conditionIfDamaged ?? []);
    if (ifHurt.size) result.changes.sort((a, b) => (a.op === "damage" ? 0 : 1) - (b.op === "damage" ? 0 : 1));
    USES.delete(state);
    cardUse(state, message.id);
    for (const change of result.changes) {
        if (ifHurt.size && change.op === "condition" && ifHurt.has(change.slug) && !(TAKEN.get(state)?.get(change.target) > 0)) {
            lines.push(`${state.targets.find((target) => target.id === change.target)?.name ?? "It"} took none of its damage: not ${change.slug}.`);
            continue;
        }
        // (Recheck 84: once a creature's token was found swapped, the rest of its changes skipped too — as its line says.)
        if (swappedTargets.has(change.target)) continue;
        const name = state.targets.find((target) => target.id === change.target)?.name ?? (change.target === "source" ? state.source.name : "a creature");
        const { actor: present, swapped } = change.target === undefined ? { actor: true } : await targetOf(state, change.target);
        if (!present) {
            // (Recheck 83: after some of its changes were written — what was skipped named, the rest kept.)
            const some = done.some((written) => written.target === change.target);
            const what = `${change.op}${change.slug ? ` (${change.slug})` : ""}`;
            if (swapped) swappedTargets.add(change.target);
            if (!missingNamed.has(change.target)) lines.push(swapped ? (some ? `${name}'s token is now another creature: its ${what} and anything after it weren't applied (what came before was).` : `${name}'s token is now another creature: nothing was applied to it.`) : `${name} isn't there any more: nothing was applied to it.`);
            missingNamed.add(change.target);
            continue;
        }
        // (2026-12-20, Distraction: a condition only for a creature of a trait — humanoids', animals' — written only on one that has it; one with
        // none of the card's traits is unaffected, and one with more than one is the GM's.)
        if (Array.isArray(change.onlyTraits) && change.onlyTraits.length) {
            const traits = new Set([...(present?.traits ?? present?.system?.traits?.value ?? [])].map((trait) => String(trait).toLowerCase()));
            const gated = [...new Set(Object.values(state.plan?.resolution?.outcomes ?? {}).flatMap((row) => (row?.effects ?? []).flatMap((effect) => effect?.onlyTraits ?? [])))];
            const held = gated.filter((trait) => traits.has(trait));
            if (!traitNoted.has(change.target)) {
                if (held.length > 1) lines.push(`${name} is ${held.join(" and ")}: its result is the GM's; nothing was applied for it.`);
                else if (!held.length) lines.push(`${name} isn't ${gated.map((trait) => (/^[aeiou]/i.test(trait) ? `an ${trait}` : `a ${trait}`)).join(" or ")}: unaffected.`);
                traitNoted.add(change.target);
            }
            if (held.length !== 1 || !change.onlyTraits.includes(held[0])) continue;
        }
        try {
            // (Recheck standards 2: one card's application, its id on each Escape-ending Effect it makes — one restraint.)
            state.applicationId ??= `${message.id ?? "card"}:${Date.now().toString(36)}`;
            // (First save review: a next stage's save gathered — one card per stage for all who must roll it, its damage rolled once.)
            if (change.op === "followUp" && change.plan) {
                if (["pollen", "splash"].includes(state.plan?.exposure)) {
                    change.plan = { ...change.plan, lockTargets: true, exposure: "poison-save", traits: change.plan.resolution.afflictionHandoff?.traits ?? [] };
                }
                const key = JSON.stringify(change.plan);
                const group = stages.get(key) ?? { plan: change.plan, targets: [] };
                group.targets.push(change.target);
                stages.set(key, group);
                done.push(change);
                continue;
            }
            // (Recheck 7, Medic!: checked again as it heals — still adjacent, not immune since the card was posted.)
            if (change.op === "heal" && (state.plan?.targeting?.adjacent || state.plan?.trigger?.immunity?.afterHeal)) {
                const why = await healRefused(state, change.target);
                if (why) { lines.push(why); continue; }
            }
            const extra = await applyChange(change, state);
            if (extra) lines.push(extra);
            done.push(change);
            // (No Hit Points lost to damage that was rolled — resisted, or a write another module refused: said, as the HP show it.)
            if (change.op === "damage" && change.instances?.some((instance) => instance.amount > 0) && Number.isFinite(Number(present?.system?.attributes?.hp?.value)) && TAKEN.get(state)?.get(change.target) === 0) lines.push(`${name} lost no Hit Points.`);
        } catch (error) {
            if (error?.swapped) {
                swappedTargets.add(change.target);
                if (!missingNamed.has(change.target)) lines.push(`${name}'s token is now another creature: its ${change.op}${change.slug ? ` (${change.slug})` : ""} and anything after it weren't applied${done.some((written) => written.target === change.target) ? " (what came before was)" : ""}.`);
                missingNamed.add(change.target);
            } else if (error?.blocked) lines.push(error.message);
            else lines.push(`Couldn't apply ${change.op} to ${name}: ${error.message}`);
        }
    }
    result.changes = done;
    // (Recheck 4: a stage not delivered — its card not made, a recipient's token gone — kept on the card for the GM to post, or roll by hand.)
    const pendingStages = [];
    let stageIndex = 0;
    for (const { plan, targets } of stages.values()) {
        const stageId = `${state.applicationId ?? message.id}:${stageIndex++}`;
        const sent = await postFollowUp(state, plan, targets, { parent: message.id, stageId }).catch((error) => ({ lines: [`Couldn't post the next save's card: ${error.message}`], missing: targets }));
        lines.push(...sent.lines);
        if (sent.missing.length) pendingStages.push({ plan, targets: sent.missing, stageId });
    }
    if (pendingStages.length) state.pendingStages = pendingStages;
    lines.push(...(await grantImmunity(state, result.changes)));
    lines.push(...(await grantPartImmunity(state, parts, result.changes, immune)));
    // Fast Swallow (batch 38): a creature it just Grabbed: its Swallow Whole's card, as its reaction.
    await fastSwallow(state, result.changes);
    await grabStrike(state, result.changes);
    // (Follow-up audit, Substitute and Summon: Lob Amoeba's amoeba, Wake the Dead's undead — for each creature whose degree makes one.)
    if (state.plan?.spawn) lines.push(...(await spawnFrom(state)));
    // "It can't use it again for 1d4 rounds": rolled now.
    const recharge = state.plan?.trigger?.recharge?.formula;
    if (recharge && state.ability.uuid) {
        const item = await fromUuid(state.ability.uuid).catch(() => null);
        const actor = item?.actor ?? (await fromUuid(state.source.actorUuid));
        if (item && actor) {
            const encounter = state.plan.exposure === "pollen" && state.source.tokenUuid
                ? encounterOf(await fromUuid(state.source.tokenUuid).catch(() => null)) : undefined;
            lines.push(await startRecharge({ actor, item, formula: recharge, tokenUuid: state.source.tokenUuid, shares: state.plan?.sharesRecharge ?? null, encounter }));
        }
    }
    const names = { source: state.source.name, ...Object.fromEntries(state.targets.map((target) => [target.id, target.name])) };
    // What happened first, then the rolls and reminders.
    const next = { ...state, status: "applied", results: [...changeLines(result.changes, names), ...lines] };
    // (Save assist: each creature's degree, for the GM to apply the printed result by hand.)
    const DEGREE_WORDS = { criticalSuccess: "critical success", success: "success", failure: "failure", criticalFailure: "critical failure" };
    // (Recheck 16: beside any other lines — a recharge — not only when there are none.)
    if (next.plan?.assist) next.results = [...next.results, ...next.targets.filter((target) => target.degree).map((target) => `${target.name}: ${DEGREE_WORDS[target.degree] ?? target.degree} — the GM applies its printed result.`)];
    if (!next.results.length) next.results = ["Nothing to apply."];
    // (2026-10-25, for other modules' follow-ups — the item module's space-picking card after Roc-Shaft Arrow's failed save: each target's
    // token and degree, on the client that applied the card.)
    const hook = { message, state: next, targets: next.targets.map((target) => ({ id: target.id, tokenUuid: target.tokenUuid ?? null, actorUuid: target.actorUuid, name: target.name, degree: target.degree ?? null })), changes: result.changes };
    let updated;
    try {
        updated = await message.update({ content: cardHTML(next), [`flags.${MODULE_ID}.${FLAG}`]: next });
        if (stateOf(game.messages?.get?.(message.id) ?? message)?.status !== "applied") throw new Error("the write didn't land");
    } catch (error) {
        UNRECORDED.set(key, { next, hook });
        throw new Error(`applied, but the card couldn't be updated (${error.message}). Press Apply again to record it; nothing is applied twice.`);
    }
    Hooks.callAll(`${MODULE_ID}.applied`, hook);
    // (Recheck 33: the riders — Plague of Ancients on a failed save, Drink Blood's benefits on a critical failure — to the GMs, each with the
    // creatures it applies to and the source's own ability linked; nothing applied or rolled for them.)
    if (next.plan?.gmRiders?.length) {
        const sourceActor = state.source.actorUuid ? await fromUuid(state.source.actorUuid).catch(() => null) : null;
        const lines = next.plan.gmRiders.map((rider) => {
            const who = next.targets.filter((target) => rider.degrees.includes(target.degree)).map((target) => htmlEscape(target.name));
            if (!who.length) return null;
            const own = rider.item ? sourceActor?.items?.find?.((entry) => entry.name?.toLowerCase() === rider.item.toLowerCase()) : null;
            return `${who.join(", ")}: ${own ? `@UUID[${own.uuid}]{${htmlEscape(own.name)}}` : htmlEscape(rider.item ?? "")} — ${htmlEscape(rider.text)}`;
        }).filter(Boolean);
        if (lines.length) await Promise.resolve(ChatMessage.create({ content: `<p><strong>${htmlEscape(state.ability.name)}</strong> — for the GM:</p>${lines.map((line) => `<p>${line}</p>`).join("")}`, speaker: { alias: "GM" }, whisper: (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id) })).catch(() => null);
    }
    // (Recheck 45, Transpose: one result for the group — any success, neither moves; otherwise the move.)
    if (next.plan?.groupResult) {
        const any = next.targets.some((target) => ["success", "criticalSuccess"].includes(target.degree));
        const line = any ? next.plan.groupResult.anySuccess : next.plan.groupResult.allFail;
        await Promise.resolve(ChatMessage.create({ content: `<p><strong>${htmlEscape(state.ability.name)}</strong>: ${htmlEscape(line)}</p>`, speaker: { alias: "GM" }, whisper: ChatMessage.getWhisperRecipients?.("GM")?.map((user) => user.id) ?? [] })).catch(() => null);
    }
    if (next.mirrorId) await refreshMirror(game.messages?.get?.(message.id) ?? message).catch(() => null);
    return updated;
}

// "Temporarily immune for 1 minute" (Frightful Presence, Stench, Demoralize):
// an effect on each target whose result grants it, which aura cards check.
async function fastSwallow(state, changes) {
    // (Grabbed, or restrained by a Grab's critical success.)
    const grabbed = changes.filter((change) => change.op === "condition" && ["grabbed", "restrained"].includes(change.slug) && change.target !== "source");
    if (!grabbed.length || !state.source?.actorUuid) return;
    const actor = await fromUuid(state.source.actorUuid);
    if (!actor || !["npc", "hazard"].includes(actor.type)) return;
    await ready;
    const abilities = actor.itemTypes.action.map((item) => ({ item, plan: compile(item) }));
    const fast = abilities.find(({ plan }) => plan?.builtin === "fast-swallow");
    const swallow = fast ? abilities.find(({ plan }) => Object.values(plan?.resolution?.outcomes ?? {}).some((row) => row?.effects?.some((effect) => effect.kind === "swallow"))) : null;
    if (!swallow) return;
    const sourceToken = state.source.tokenUuid ? await fromUuid(state.source.tokenUuid) : null;
    for (const change of grabbed) {
        const target = state.targets.find((entry) => entry.id === change.target);
        const token = target?.tokenUuid ? await fromUuid(target.tokenUuid) : null;
        if (token) await postCard({ plan: swallow.plan, item: swallow.item, sourceActor: actor, sourceToken, tokens: [token.object ?? token], cause: `${fast.item.name} (its reaction)` });
    }
}

// (Batch 197, Deadly Mandibles: a creature its card just grabbed — its reaction Strike at it, a note for the GM to roll from its sheet.)
async function grabStrike(state, changes) {
    const grabbed = changes.filter((change) => change.op === "condition" && ["grabbed", "restrained"].includes(change.slug) && change.target !== "source");
    if (!grabbed.length || !state.source?.actorUuid) return;
    const actor = await fromUuid(state.source.actorUuid);
    if (!actor || !["npc", "hazard"].includes(actor.type)) return;
    await ready;
    const answer = actor.itemTypes.action.map((item) => ({ item, plan: compile(item) })).find(({ plan }) => plan?.builtin === "reaction-strike" && plan.triggers?.includes("grabs"));
    if (!answer) return;
    const sourceToken = state.source.tokenUuid ? await fromUuid(state.source.tokenUuid) : null;
    const names = grabbed.map((change) => state.targets.find((entry) => entry.id === change.target)?.name).filter(Boolean);
    await noteToGM(actor, sourceToken, [`<strong>${answer.item.name}</strong> (its reaction): ${answer.plan.note ? `${answer.plan.note} ` : ""}Then its ${answer.plan.strike} Strike at ${names.join(", ") || "the creature it grabbed"}: roll it from its sheet.`]);
}

// (2026-10-27) The part immunities a card's changes earn (src/live/part-immunity.js): an "Immune: <condition> (<ability>)" Effect for their time.
async function grantPartImmunity(state, parts, changes, immune) {
    if (!parts.length) return [];
    const item = state.ability.uuid ? await fromUuid(state.ability.uuid).catch(() => null) : null;
    const lines = [];
    for (const { target: id, part } of partsEarned(changes, state.targets, parts, immune)) {
        const { target, actor } = await targetOf(state, id);
        if (!actor) continue;
        await actor.createEmbeddedDocuments("Item", [partImmunityEffect(MODULE_ID, part, {
            ability: { name: state.ability.name, img: item?.img },
            source: { actorUuid: state.source.actorUuid, name: state.source.name },
            conditionName: game.pf2e.ConditionManager.getCondition(part.condition)?.name ?? part.condition,
            time: { worldTime: game.time.worldTime, initiative: game.combat?.started ? game.combat.combatant?.initiative ?? null : null }
        })]);
        lines.push(`${target.name} ${partWords(part, state.ability.name, true)}`);
    }
    return lines;
}

async function healRefused(state, id) {
    const { target, actor } = await targetOf(state, id);
    const token = target?.tokenUuid ? await fromUuid(target.tokenUuid).catch(() => null) : null;
    if (state.plan.targeting?.adjacent) {
        const from = state.source.tokenUuid ? await fromUuid(state.source.tokenUuid).catch(() => null) : null;
        if (!from || !token || !adjacentTo(from, token)) return `${target?.name ?? "A target"} isn't adjacent to ${state.source.name} any more: not healed.`;
    }
    const immunity = state.plan.trigger?.immunity;
    const key = immunity ? immunityKey(state.plan, state.ability.name) : null;
    if (key && actor && isImmune(immunityFlags(actor), { slug: key, source: immunity.against === "all" ? null : state.source.actorUuid })) return `${target.name} is already immune to ${state.ability.name}: not healed.`;
    return null;
}

async function grantImmunity(state, applied = null) {
    const immunity = state.plan?.trigger?.immunity;
    // (2026-10-20: its own key first — an item's grades share one — trigger.immunity.slug.)
    const slug = immunityKey(state.plan, state.ability.name);
    if (!immunity?.duration || !slug) return [];
    const item = state.ability.uuid ? await fromUuid(state.ability.uuid).catch(() => null) : null;
    const lines = [];
    for (const target of state.targets) {
        if (!immunityApplies(immunity, target.degree)) continue;
        // (Saves audit pilot, Medic!: "after which the target is immune" — only a creature whose healing was applied.)
        if (immunity.afterHeal && !(applied ?? []).some((change) => change.op === "heal" && !change.failed && change.gained > 0 && change.target === target.id)) continue;
        const { actor } = await targetOf(state, target.id);
        if (!actor) continue;
        const source = immunity.against === "all" ? null : state.source.actorUuid;
        if (isImmune(immunityFlags(actor), { slug, source })) continue;
        const data = immunityEffect(MODULE_ID, immunity, {
            ability: { name: state.ability.name, slug, img: item?.img },
            source: { actorUuid: state.source.actorUuid, name: state.source.name },
            time: { worldTime: game.time.worldTime, initiative: game.combat?.started ? game.combat.combatant?.initiative ?? null : null }
        });
        if (state.plan?.curse || state.plan?.sharedAction === "stars") {
            try { await actor.createEmbeddedDocuments("Item", [data]); } catch { /* Verify below. */ }
            if (!isImmune(immunityFlags(actor), { slug, source })) {
                lines.push(`${target.name}: mark the 24-hour immunity by hand. The effect was not saved.`);
                continue;
            }
        } else await actor.createEmbeddedDocuments("Item", [data]);
        lines.push(`${target.name} is immune to ${immunity.against === "all" ? `every ${state.ability.name}` : `${state.source.name}'s ${state.ability.name}`}${immunity.duration.unit === "unlimited" ? " for good" : ` for ${immunity.duration.value} ${immunity.duration.unit.replace(/s$/, immunity.duration.value === 1 ? "" : "s")}`}`);
    }
    return lines;
}

// (Recheck 114: one test for a row held to the creature it was made for — a locked card's, or any rolled row.)
const rowBound = (state, target) => Boolean(state.plan?.lockTargets || target?.degree);

async function targetOf(state, id) {
    // The user itself (Trip's critical failure, Escape's success).
    if (id === "source") {
        const token = state.source.tokenUuid ? await fromUuid(state.source.tokenUuid) : null;
        return { target: { id: "source", name: state.source.name }, token, actor: token?.actor ?? (await fromUuid(state.source.actorUuid)) };
    }
    const target = state.targets.find((entry) => entry.id === id);
    if (!target) return {};
    const token = target.tokenUuid ? await fromUuid(target.tokenUuid) : null;
    // (Recheck 81/82: a locked card's creature is the one it was posted for — its token now someone else's actor is no target (said so as it's
    // applied, the others still written).)
    // (Recheck 113: and a rolled row on any card — its result is that creature's, never the next one's on the token.)
    if (rowBound(state, target) && token?.actor && target.actorUuid && token.actor.uuid !== target.actorUuid) return { target, token, actor: null, swapped: true };
    return { target, token, actor: token?.actor ?? (await fromUuid(target.actorUuid)) };
}

// A condition whose value is rolled (the core's valueRoll, kept when the text gives dice): the roll, posted, at least 1 — as the spell
// module's basic saves do.
const rollsValue = (change) => change?.op === "condition" && !Number.isFinite(change.value) && typeof change.valueRoll === "string" && change.valueRoll.trim() !== "";

async function withRolledValue(change, state, name, actor) {
    const roll = await new Roll(change.valueRoll).evaluate();
    try { await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor: actor ?? undefined }), flavor: `${state.ability?.name ?? "Ability"}: ${name ?? "a creature"}'s ${change.slug} value (${change.valueRoll})` }); } catch (_) {}
    const { valueRoll, ...rest } = change;
    return { ...rest, value: Math.max(1, Number(roll.total) || 0), rolled: valueRoll };
}

// The parts of a damage roll from a change's instances, as PF2e writes them (Recheck 47's splash; Astra's C3 review, Dirty Trick: precision damage
// inside an instance of its type — "(3 + 1[precision])[fire]" — so precision immunity and the type's IWR both see it; alone, "(1[precision])[fire]").
export function damageParts(instances) {
    const flavorOf = (instance) => [...(instance.category === "persistent" ? ["persistent"] : []), instance.type ?? "untyped", ...(instance.materials ?? [])].join(",");
    const landed = instances.filter((instance) => instance.amount > 0);
    const precise = landed.filter((instance) => instance.category === "precision");
    return landed.filter((instance) => instance.category !== "precision").map((instance) => {
        const flavor = flavorOf(instance);
        const extra = instance.category ? [] : precise.filter((each) => flavorOf(each) === flavor);
        for (const each of extra) precise.splice(precise.indexOf(each), 1);
        // (Recheck 47, Blood Storm: splash kept as PF2e writes it — "(1[splash])[electricity]" — so its splash rules and IWR see it.)
        if (instance.category === "splash") return `(${instance.amount}[splash])[${flavor}]`;
        return extra.length ? `(${instance.amount} + ${extra.map((each) => `${each.amount}[precision]`).join(" + ")})[${flavor}]` : `${instance.amount}[${flavor}]`;
    }).concat(precise.map((instance) => `(${instance.amount}[precision])[${flavorOf(instance)}]`));
}
export const damageRollClass = () => (CONFIG.Dice?.rolls ?? []).find((roll) => roll?.name === "DamageRoll");

// (2026-10-26, for the item module's Exsanguinate: what each target actually took — after its resistances, from its Hit Points and temporary
// ones — as a card's changes are applied in turn, for a later tempHp change's fromDamage { of, fraction, afterResistances }.)
const TAKEN = new WeakMap();
const hitPointsOf = (actor) => (Number(actor?.system?.attributes?.hp?.value) || 0) + (Number(actor?.system?.attributes?.hp?.temp) || 0);
// The times a PF2e Effect counts: a condition for one of them is an Effect that grants it, for that time (2026-10-27: hours and days too —
// Grease Snare's "clumsy 1 for 1 hour" stayed on for good).
const TIMED_UNITS = ["rounds", "minutes", "hours", "days"];

// (2026-12-25: a stand and its user share Hit Points, so one effect on both counts once. The Stand module knows it by the same `effectUse`
// on each creature's damage: this card's id, and which of the creature's damages it is.)
const USES = new WeakMap();
let useSerial = 0;
const cardUse = (state, id = null) => { if (!USES.has(state)) USES.set(state, { id: id ?? `${Date.now().toString(36)}.${++useSerial}`, counts: new Map() }); return USES.get(state); };
function effectUse(state, kind, target) {
    const use = cardUse(state), key = `${kind}:${target}`, n = use.counts.get(key) ?? 0;
    use.counts.set(key, n + 1);
    return `ability:${use.id}:${kind}:${n}`;
}

// One change from the core, applied in Foundry. Returns an extra line for the card, or null.
// (2026-10-15: exported on the module api as api.live.applyChange for the item module's cards — run it on the active GM's client, with a state
// { plan, ability: { name, uuid }, source: { actorUuid, tokenUuid, name }, targets: [{ id, actorUuid, tokenUuid, name }] }. Keep its
// signature stable.)
export async function applyChange(change, state) {
    const { target, token, actor, swapped } = await targetOf(state, change.target);
    // (Recheck 83: a locked row's token turned into another creature between the check and this write — an explicit skip, never counted as done.)
    if (swapped) throw Object.assign(new Error(`its token is now another creature; this wasn't applied`), { swapped: true });
    if (!actor && change.target !== undefined) return null;
    // (2026-10-27, for the item module's cards: a value the text rolls, "Drained 1d4" — the core's valueRoll, rolled here when the caller
    // hasn't.)
    if (rollsValue(change)) {
        const rolled = await withRolledValue(change, state, target?.name, actor);
        const line = await applyChange(rolled, state);
        return [`${target?.name ?? "A creature"}'s ${change.slug} rolled ${change.valueRoll}: ${rolled.value}`, line].filter(Boolean).join("; ");
    }
    switch (change.op) {
        case "damage": {
            // (2026-10-16: a material the damage carries — "3d8[fire,silver]", the core's instance.materials — back in its flavor, which PF2e's
            // DamageRoll reads, so a weakness to silver applies.)
            const parts = damageParts(change.instances);
            if (!parts.length) return null;
            const DamageRoll = damageRollClass();
            const roll = await new DamageRoll(parts.length === 1 ? parts[0] : `{${parts.join(",")}}`).evaluate();
            const item = itemOnly(state.ability.uuid ? await fromUuid(state.ability.uuid).catch(() => null) : null);
            const held = state.plan?.bodyStrike ? await bodyParticipants(state) : null;
            const before = hitPointsOf(actor);
            // (2026-10-27: its roll options and the resistance and immunities it ignores, src/live/card.js damageExtras.)
            const { rollOptions, ...ignores } = damageExtras(state.plan);
            const options = { damage: roll, token: token ?? undefined, item: item ?? undefined, effectUse: effectUse(state, "damage", change.target), ...(rollOptions ? { rollOptions: new Set(rollOptions) } : {}), ...ignores };
            let receipt;
            if (held || state.plan?.illusionCost) receipt = await linkedDamage(actor, options);
            else await actor.applyDamage(options);
            const taken = Math.max(0, receipt?.lost ?? before - hitPointsOf(actor));
            if (!TAKEN.has(state)) TAKEN.set(state, new Map());
            TAKEN.get(state).set(change.target, (TAKEN.get(state).get(change.target) ?? 0) + taken);
            if (held && !receipt) return "No damage receipt. Check the target's loss and apply half to the grabbed creature by hand.";
            if (held && taken >= 2) {
                const amount = Math.floor(taken / 2);
                try {
                    const damage = await new DamageRoll(amount + "[bludgeoning]").evaluate();
                    const current = await fromUuid(held.uuid);
                    if (current?.actor?.uuid !== state.plan.heldVictim.actor) throw new Error("changed victim");
                    await linkedDamage(current.actor, { damage, token: current, item: item ?? undefined, rollOptions: new Set(["item:magical"]) });
                    return "The grabbed creature takes half (" + amount + " bludgeoning before its own resistances).";
                } catch {
                    return "The Strike landed. Check the grabbed creature's " + amount + " bludgeoning by hand before applying any missing damage.";
                }
            }
            return null;
        }
        case "condition": {
            if (state.plan?.increment === change.slug && ["drained", "doomed"].includes(change.slug)) {
                return serially(`increment:${actor.uuid}:${change.slug}`, async () => {
                    const current = () => actor.itemTypes.condition.find(c => c.active && c.slug === change.slug)?.value ?? 0;
                    const before = current();
                    change.value = before ? before + 1 : change.value;
                    await setCondition(actor, change.slug, change.value);
                    if (current() < change.value) throw notMade(`Check ${change.slug} by hand. It should be ${change.value}.`);
                    return null;
                });
            }
            if (change.slug === "persistent-damage") {
                const DamageRoll = damageRollClass();
                // Its dice ("1d4 bleed" rolls each round), unless a basic save halved or doubled the rolled amount.
                const dice = change.damage?.dice?.length && !change.damage?.multiplier ? instanceFormula(change.damage) : null;
                const roll = await new DamageRoll(`(${change.damage?.formula ?? dice ?? change.damage?.amount ?? 1})[${["persistent", change.damage?.type ?? "untyped", ...(change.damage?.materials ?? [])].join(",")}]`).evaluate();
                // (Recheck 52: its first application with the card's damage options — an area's "area-damage" — as the damage change gets them.)
                const { rollOptions, ...ignores } = damageExtras(state.plan);
                const options = { damage: roll, token: token ?? undefined, effectUse: effectUse(state, "persistent", change.target), ...(rollOptions ? { rollOptions: new Set(rollOptions) } : {}), ...ignores };
                if (state.plan?.linkedQi) return disrupt(actor, state.plan.linkedQi, () => linkedDamage(actor, options));
                await actor.applyDamage(options);
                return null;
            }
            // Already slowed (batch 75): "a failed save causes it to be Petrified permanently" — the worse condition, for its time or for good.
            if (change.escalate?.slug && actor.itemTypes.condition.some((condition) => condition.slug === change.escalate.if && condition.active)) {
                const worse = change.escalate;
                if (worse.duration?.mode === "fixed" && TIMED_UNITS.includes(worse.duration.unit)) {
                    await timedCondition(actor, worse.slug, worse.value, worse.duration, state);
                    return `${target.name} was already ${worse.if}: ${worse.slug}, ${durationText(worse.duration, state.source.name, target.name)}`;
                }
                await setCondition(actor, worse.slug, worse.value);
                return `${target.name} was already ${worse.if}: ${worse.slug}${worse.duration ? "" : " (until it's restored)"}`;
            }
            // Off-guard to one creature's attacks (Feint, Create a Diversion): an effect on that creature.
            if (change.slug === "off-guard" && change.scope?.attacker) return scopedOffGuard(state, change);
            // While it stays in the aura (Aura of Sobs' stupefied): an effect scripts/auras.js ends when it leaves.
            if (change.duration?.mode === "in-aura" && (await applyAuraCondition(actor, change, state))) {
                const after = change.duration.after;
                return `${target.name}'s ${change.slug} lasts while it stays in the aura${after ? `, and ${after.value} ${after.value === 1 ? after.unit.replace(/s$/, "") : after.unit} after it leaves` : ""}`;
            }
            // (2026-10-17: "dazzled while the persistent damage lasts" — Sparking Spellgun: an Effect granting it, ended with the creature's last
            // persistent damage of that type, scripts/floors.js; none of it, no condition.)
            if (change.duration?.mode === "while" && change.duration.persistent) {
                const type = change.duration.persistent;
                return (await applyWhilePersistent(actor, change.slug, change.value, type, state))
                    ? `${target.name}'s ${change.slug} lasts while it takes persistent ${type} damage`
                    : `${target.name} takes no persistent ${type} damage, so it isn't ${change.slug}`;
            }
            // (2026-10-20: "The target reduces its slowed condition by 1" — the core's stack, by below 0: that much lower, gone at 0; nothing when
            // it has none.)
            if (Number(change.stack?.by) < 0) {
                const existing = actor.itemTypes.condition.find((condition) => condition.slug === change.slug && condition.active);
                if (!existing) return `${target.name} isn't ${change.slug}`;
                const lower = Math.max(0, (Number(existing.value) || 0) + Number(change.stack.by));
                if (lower > 0) await game.pf2e.ConditionManager.updateConditionValue(existing.id, actor, lower);
                else await actor.decreaseCondition(change.slug, { forceRemove: true });
                return lower > 0 ? `${target.name}'s ${change.slug} drops to ${lower}` : `${target.name} is no longer ${change.slug}`;
            }
            // (2026-10-20: "a new Will save at the end of each of its turns" — duration.saveEnds, src/live/recurring.js: scripts/recurring.js posts
            // the saves. One that escalates: the condition itself, with an Effect that keeps its saves; otherwise an Effect that grants it, for
            // its time or until a save ends it.)
            const recurring = change.duration?.saveEnds ? recurringSpec(change.duration.saveEnds, planDC(state)) : null;
            if (recurring) {
                const words = `; ${recurringWords(recurring)}`;
                if (recurring.mode === "escalate") {
                    const now = Number(actor.itemTypes.condition.find((condition) => condition.slug === change.slug && condition.active)?.value) || 0;
                    const value = change.stack && now > 0 && Number.isFinite(change.value) ? Math.min(Number(change.stack.max) || Infinity, now + (Number(change.stack.by) || 1)) : change.value;
                    await setCondition(actor, change.slug, value);
                    // (2026-12-20, Astra's full Ability review standards 2: the tracker keeps the condition it steps — its id — and the value
                    // the creature had before, so ending it takes back only this.)
                    const held = actor.itemTypes.condition.find((condition) => condition.slug === change.slug && condition.active);
                    await saveTracker(actor, change.slug, { ...recurring, conditionId: held?.id ?? null, baseline: now }, state);
                    return `${target.name} is ${change.slug}${Number.isFinite(value) ? ` ${value}` : ""}${words}`;
                }
                const fixed = change.duration.mode === "fixed" && TIMED_UNITS.includes(change.duration.unit);
                const duration = fixed ? (change.duration.valueRoll ? { ...change.duration, value: (await new Roll(change.duration.valueRoll).evaluate()).total } : change.duration) : { mode: "unlimited", ...(change.duration.escape ? { escape: change.duration.escape } : {}) };
                await timedCondition(actor, change.slug, change.value, duration, state, { recurring });
                return `${target.name} is ${change.slug}${fixed ? ` for ${durationText(duration, state.source.name, target.name)}` : ""}${words}`;
            }
            // (2026-10-20: "Immobilized for 1 minute or until it Escapes (DC 27)", "Slowed 1" until it Escapes: an Effect granting it, for its time or
            // until removed, that a successful Escape ends — scripts/escape.js.)
            if (change.duration?.escape && (change.duration.mode === "until-escape" || (change.duration.mode === "fixed" && TIMED_UNITS.includes(change.duration.unit)))) {
                const duration = change.duration.valueRoll ? { ...change.duration, value: (await new Roll(change.duration.valueRoll).evaluate()).total } : change.duration;
                await timedCondition(actor, change.slug, change.value, duration, state);
                return `${target.name}'s ${change.slug} lasts ${duration.mode === "fixed" ? `${durationText(duration, state.source.name, target.name)} or ` : ""}until it Escapes (DC ${duration.escape.dc})`;
            }
            // A condition with a duration: a PF2e effect that grants it and ends on the monster's turn.
            if (change.duration?.mode === "fixed" && TIMED_UNITS.includes(change.duration.unit)) {
                // "for 1d4 rounds": rolled for each creature.
                const duration = change.duration.valueRoll ? { ...change.duration, value: (await new Roll(change.duration.valueRoll).evaluate()).total } : change.duration;
                await timedCondition(actor, change.slug, change.value, duration, state);
                const limit = state.plan?.conditionNotes?.[change.slug];
                return `${target.name}'s ${change.slug} lasts ${durationText(duration, state.source.name, target.name)}${change.duration.valueRoll ? ` (rolled ${change.duration.valueRoll})` : ""}${saveEndsText(change)}${limit ? ` — ${limit}` : ""}`;
            }
            // A condition that grows with each later failure (batch 74): what it already has plus the stack, to its maximum.
            const now = Number(actor.itemTypes.condition.find((condition) => condition.slug === change.slug && condition.active)?.value) || 0;
            if (change.stack && now > 0 && Number.isFinite(change.value)) {
                const grown = Math.min(Number(change.stack.max) || Infinity, now + (Number(change.stack.by) || 1));
                await setCondition(actor, change.slug, grown);
                return `${target.name}'s ${change.slug} grows to ${grown}${Number.isFinite(change.stack.max) && grown >= change.stack.max ? " (its maximum)" : ""}`;
            }
            await setCondition(actor, change.slug, change.value);
            // "Fleeing for as long as it's frightened": the GM ends it with that condition.
            if (change.duration?.mode === "while" && change.duration.condition) return `${target.name}'s ${change.slug} lasts as long as it's ${change.duration.condition}`;
            // (Batch 311: a new save at the end of each of its turns — the GM rolls it.)
            if (change.duration?.saveEnds) return `${target.name} is ${change.slug}${saveEndsText(change)}`;
            return null;
        }
        case "effect":
            // Swallowed: an effect granting grabbed and slowed 1, with the damage at the end of each turn (scripts/swallow.js).
            if (change.effect?.kind === "swallow") return applySwallow(state, actor, change.effect);
            if (change.effect?.kind === "disarm") return disarm(actor, change.effect, target);
            if (change.effect?.kind === "modifier") return penaltyEffect(actor, change.effect.modifier, state, change.against ?? null);
            if (change.effect?.kind === "native") return nativeEffect(actor, change.effect, state, state.targets.find((entry) => entry.id === change.target)?.degree ?? null);
            if (change.effect?.kind === "note" && ["talk", "stars"].includes(state.plan?.sharedAction))
                return sharedEffect(state, target, enemyOf);
            if (change.effect?.kind === "note" && state.plan?.previous === "bond")
                return bindParasite(state,encounterOf);
            if (change.effect?.kind === "note" && ["shroud","tooth"].includes(state.plan?.previous))
                return attachPrevious(state, actor, target);
            if (change.effect?.kind === "note" && state.plan?.shadow) return markShadow(state, actor);
            if (change.effect?.kind === "note" && state.plan?.shadowFear) return raiseFear(actor, setCondition);
            if (change.effect?.kind === "note" && state.plan?.curse) return applyCurse(actor, change.effect.note, state);
            if (change.effect?.kind === "note") return noteEffect(actor, change.effect.note, state);
            // (2026-10-16: a condition floor — "can't reduce its sickened value below 1 while the persistent fire damage lasts", the item
            // module's save rows; scripts/floors.js.)
            if (change.effect?.kind === "floor") {
                const floor = change.effect.floor;
                const duration = floor?.duration;
                const rounds = floor?.lifetime === "fixed" && duration ? (duration.anchor === "target-turn" ? turnRounds(duration, actor.uuid) : duration.anchor === "source-turn" ? turnRounds(duration, state.source.actorUuid) : duration.value) : null;
                const done = await applyFloor(actor, floor, state, { rounds, anchor: (created) => anchorToTarget(created, actor, duration) });
                return done ? `${target.name}: ${done}` : null;
            }
            return null;
        case "end": {
            // Escape: the user's grabbed or restrained ends (an effect granting it goes with it).
            if (change.what?.stabilize) {
                await actor.decreaseCondition?.("dying", { forceRemove: true });
                return `${target.name} is stabilized (still unconscious)`;
            }
            const slugs = change.what?.conditions ?? [];
            // (Follow-up audit A4, Snuff: "persistent-damage-fire" — that type's persistent damage, no other.)
            const matching = () => actor.itemTypes.condition.filter((condition) => slugs.includes(condition.slug) || (condition.slug === "persistent-damage" && slugs.includes(`persistent-damage-${condition.system?.persistent?.damageType}`)));
            const found = matching();
            if (found.length) await actor.deleteEmbeddedDocuments("Item", found.map((condition) => condition.id));
            // (Recheck 112: read back — one a module or the GM's permissions kept is said, not counted as gone.)
            const surviving = matching();
            const left = new Set(surviving.map((condition) => condition.id));
            const gone = found.filter((condition) => !left.has(condition.id));
            const kept = found.filter((condition) => left.has(condition.id));
            const words = (condition) => (condition.slug === "persistent-damage" ? `taking persistent ${condition.system?.persistent?.damageType ?? ""} damage`.replace(/ {2,}/g, " ") : condition.slug);
            // (Recheck 114: each kind said once — gone only where none of it is left; one still there says how many of its own couldn't be removed.)
            const keptWords = [...new Set(kept.map(words))];
            // (Recheck 115: what's there now decides the status — one made as another was deleted counts as still there; the ids stay the originals'.)
            const fresh = surviving.filter((condition) => !found.some((entry) => entry.id === condition.id));
            const newWords = [...new Set(fresh.map(words))].filter((word) => !keptWords.includes(word));
            const goneWords = [...new Set(gone.map(words))].filter((word) => !keptWords.includes(word) && !newWords.includes(word));
            const blockedWords = keptWords.map((word) => {
                const of = found.filter((condition) => words(condition) === word).length, left = kept.filter((condition) => words(condition) === word).length;
                return left < of ? `${word} — ${left} of its ${of} couldn't be removed` : `${word} — its removal was blocked`;
            });
            blockedWords.push(...newWords.map((word) => `${word} — a new one appeared as it was removed`));
            const said = [goneWords.length ? `${target.name} is no longer ${goneWords.join(" or ")}` : null, blockedWords.length ? `${target.name} is still ${blockedWords.join("; still ")}` : null].filter(Boolean);
            // (Recheck 114: nothing there to end — gone before Apply — said, and not counted as done.)
            if (!found.length) throw Object.assign(new Error(`${target.name} already wasn't ${slugs.map((slug) => (/^persistent-damage-/.test(slug) ? `taking persistent ${slug.slice("persistent-damage-".length)} damage` : slug)).join(" or ")}; nothing to end`), { blocked: true });
            // (Recheck 113: nothing ended — not counted as done, so the applied hook doesn't report it; some ended — the change says which.)
            if (kept.length && !gone.length) throw Object.assign(new Error(said.join("; ")), { blocked: true });
            const appeared = fresh.map((condition) => condition.id);
            if (kept.length || appeared.length) change.ended = { removed: gone.map((condition) => condition.id), blocked: kept.map((condition) => condition.id), ...(appeared.length ? { appeared } : {}) };
            return said.length ? said.join("; ") : null;
        }
        // Healing on the creature (batch 31: Drink Blood's "regains 10 Hit Points, gaining any excess as temporary Hit Points").
        case "heal": {
            // (2026-10-15: a dying creature healed to 1 HP or more loses Dying and Unconscious and gains Wounded — the core's dying recovery,
            // shared with the spell and item modules; PF2e leaves Dying to the table.)
            const wasDying = isDying(actor);
            // (A stand and its user: what this effect already healed the other of them doesn't heal the Hit Points they share again.)
            const share = await game.modules?.get?.("pf2e-stand-class-archetype")?.api?.shareHit?.(actor, -change.amount, effectUse(state, "heal", change.target)) ?? null;
            const hp = actor.system?.attributes?.hp ?? {};
            const value = Number(hp.value) || 0;
            const max = Number(hp.max) || value;
            const amount = share ? -share.delta : change.amount;
            const healed = Math.min(amount, Math.max(0, max - value));
            const excess = change.excessAsTemp ? amount - healed : 0;
            const update = { "system.attributes.hp.value": value + healed };
            if (excess > (Number(hp.temp) || 0)) update["system.attributes.hp.temp"] = excess;
            // (All of it counted already: the Hit Points stay as they are.)
            if (share && !amount) delete update["system.attributes.hp.value"];
            await actor.update(update, ...(share ? [share.options] : []));
            // (2026-12-20, Astra's full Ability review spec 2: the HP read back — a write that didn't land says so, no false receipt.)
            const after = Number(actor.system?.attributes?.hp?.value) || 0;
            if (healed > 0 && after !== value + healed) { change.failed = true; return `${target.name}'s healing couldn't be written (still ${after} Hit Points) — the GM heals it by hand`; }
            change.gained = after - value;
            const revived = await recoverFromDying(actor, wasDying);
            return `${target.name} regains ${healed} Hit Points${excess > 0 ? ` and has ${Math.max(excess, Number(hp.temp) || 0)} temporary Hit Points` : ""}${revived ? `. ${revivedNote(revived)}` : ""}`;
        }
        // Temporary Hit Points (batch 30): the higher of its current and these (they don't stack); how long they last, for the GM.
        case "tempHp": {
            // (A share of what a target took after its resistances, as this card applied it: Exsanguinate's half.)
            let amount = change.amount;
            if (change.fromDamage?.afterResistances) {
                const taken = TAKEN.get(state)?.get(change.fromDamage.of);
                if (Number.isFinite(taken)) amount = Math.floor(taken * (Number(change.fromDamage.fraction) || 1));
                if (!(amount > 0)) return `${target.name} gains no temporary Hit Points (no damage was taken)`;
            }
            const current = Number(actor.system?.attributes?.hp?.temp) || 0;
            const lasting = change.duration?.mode === "fixed" && change.duration.value ? `, for ${change.duration.value} ${change.duration.value === 1 ? String(change.duration.unit).replace(/s$/, "") : change.duration.unit}` : "";
            // (2026-10-26: for a set time, PF2e's own TempHP rule on an Effect that lasts it — "You lose any remaining temporary Hit Points after
            // 1 minute": they go when it ends.)
            if (lasting && TIMED_UNITS.includes(change.duration.unit) && amount > current) {
                await actor.createEmbeddedDocuments("Item", [{
                    name: `Temporary Hit Points (${state.ability?.name ?? "ability"})`,
                    type: "effect",
                    img: "icons/svg/regen.svg",
                    system: { slug: "temporary-hit-points", duration: { value: Number(change.duration.value), unit: change.duration.unit, expiry: "turn-start", sustained: false }, rules: [{ key: "TempHP", value: amount }], description: { value: `<p>${amount} temporary Hit Points${lasting}.</p>` } },
                    flags: { [MODULE_ID]: { tempHp: { amount, source: state.ability?.name ?? null } } }
                }]);
            } else if (amount > current) await actor.update({ "system.attributes.hp.temp": amount });
            return amount > current ? `${target.name} has ${amount} temporary Hit Points${lasting}` : `${target.name} keeps its ${current} temporary Hit Points (more than ${amount})`;
        }
        case "affliction":
            return handOffAffliction(state, target, actor, change.data);
        // "…save or instantly die": at 0 HP and marked dead (the GM pressed Apply on the results).
        // (Batch 257: a second save for the creature, "… save or be exposed to its venom" — the poison's own card on it.)
        case "followUp": {
            if (change.plan) return (await postFollowUp(state, change.plan, [change.target])).lines.join(" ") || null;
            const sourceActor = await fromUuid(state.source.actorUuid).catch(() => null);
            const sourceToken = state.source.tokenUuid ? await fromUuid(state.source.tokenUuid).catch(() => null) : null;
            const item = state.ability?.uuid ? await fromUuid(state.ability.uuid).catch(() => null) : null;
            if (!change.plan || !sourceActor || !token) return null;
            await postCard({ plan: change.plan, item: item ?? { name: state.ability?.name ?? change.plan.source?.name ?? "Follow-up", uuid: null }, sourceActor, sourceToken, tokens: [token.object ?? token] });
            return `${target.name}: its next save's card follows`;
        }
        case "death": {
            if (change.ifReducedTo !== undefined) return null;
            await actor.update({ "system.attributes.hp.value": 0 });
            if (!actor.statuses?.has?.("dead")) await actor.toggleStatusEffect?.("dead", { active: true, overlay: true });
            return null;
        }
        case "move":
            return forcedMove(state, target, token, change);
        case "note":
        default:
            return null;
    }
}

// (First save review: one stage's card for every creature that must roll it — postCard's audience handling decides who sees it.)
// (Recheck 4: the earlier card's hidden source carried; the card's id checked; each recipient accounted for. → { lines, missing: [target ids] })
// (Recheck 5: a stage with a recipient missing waits whole — its damage rolled once, for all of them, when the GM posts it; a stage already
// delivered — its card tagged with this parent and stage — found, not posted again.)
const STAGES_POSTED = new Map();
// (Recheck 6: a remembered id counts only while that card still exists — one deleted since is posted again.)
const deliveredStage = (stageOf) => (stageOf ? (game.messages?.get?.(STAGES_POSTED.get(`${stageOf.parent}|${stageOf.stageId}`)) ? { id: STAGES_POSTED.get(`${stageOf.parent}|${stageOf.stageId}`) } : null) ?? [...(game.messages?.contents ?? game.messages?.values?.() ?? [])].find((entry) => { const tag = entry.flags?.[MODULE_ID]?.[FLAG]?.stageOf; return tag?.parent === stageOf.parent && tag.stageId === stageOf.stageId; }) ?? null : null);
async function postFollowUp(state, plan, targetIds, stageOf = null) {
    const check = plan?.resolution?.check;
    const what = check ? `${statisticLabel(check.statistic)} save (DC ${check.against?.value ?? "?"})` : "next save";
    const nameOf = (id) => state.targets.find((entry) => entry.id === id)?.name ?? "a creature";
    const sourceActor = await fromUuid(state.source.actorUuid).catch(() => null);
    const sourceToken = state.source.tokenUuid ? await fromUuid(state.source.tokenUuid).catch(() => null) : null;
    const item = state.ability?.uuid ? await fromUuid(state.ability.uuid).catch(() => null) : null;
    if (!sourceActor) return { lines: [`${targetIds.map(nameOf).join(", ")}: the ${what} couldn't be posted (its source is gone) — the GM rolls it by hand.`], missing: [] };
    const tokens = [];
    const present = [];
    const gone = [];
    for (const id of targetIds) {
        const target = state.targets.find((entry) => entry.id === id);
        const token = target?.tokenUuid ? await fromUuid(target.tokenUuid).catch(() => null) : null;
        if (token && (!plan.lockTargets || target.actorUuid === token.actor?.uuid)) { tokens.push(token.object ?? token); present.push(id); } else gone.push(id);
    }
    if (gone.length) return { lines: [`${gone.map(nameOf).join(", ")}: no token on the scene for the ${what}, so it waits for all of ${targetIds.map(nameOf).join(", ")} (one damage roll) — press Post the next save once it's back, or the GM rolls it by hand.`], missing: targetIds };
    const lines = [];
    if (deliveredStage(stageOf)) return { lines: [`${present.map(nameOf).join(", ")}: the ${what} card was already posted.`], missing: [] };
    const poison = plan.exposure === "poison-save" ? plan.resolution.afflictionHandoff : null;
    const postedItem = poison ? { name: poison.name, uuid: poison.uuid ?? null } : item ?? { name: state.ability?.name ?? plan.source?.name ?? "Follow-up", uuid: null };
    const card = await postCard({ plan, item: postedItem, sourceActor, sourceToken, tokens, gmOnly: Boolean(poison && state.gmOnly), sourceHidden: Boolean(state.sourceHidden || hiddenTokenOf(sourceToken)), stageOf }).catch(() => null);
    if (card?.id && stageOf) STAGES_POSTED.set(`${stageOf.parent}|${stageOf.stageId}`, card.id);
    if (!card?.id) return { lines: [...lines, `${present.map(nameOf).join(", ")}: the ${what} card couldn't be posted — press Post the next save, or the GM rolls it by hand.`], missing: [...gone, ...present] };
    return { lines: [...lines, `${present.map(nameOf).join(", ")}: the ${what} card follows.`], missing: gone };
}
// (Recheck 4: the stages left undelivered, posted now — only those, nothing of the first stage again.)
async function postPendingStages(message, state) {
    const pending = state.pendingStages ?? [];
    if (!pending.length) return null;
    const lines = [];
    const left = [];
    for (const stage of pending) {
        const stageOf = { parent: message.id, stageId: stage.stageId ?? `${message.id}:pending` };
        const sent = await postFollowUp(state, stage.plan, stage.targets, stageOf).catch((error) => ({ lines: [`Couldn't post the next save's card: ${error.message}`], missing: stage.targets }));
        lines.push(...sent.lines);
        if (sent.missing.length) left.push({ ...stage, targets: sent.missing, stageId: stageOf.stageId });
    }
    // (The earlier "couldn't be posted" lines replaced by what happened now; the update read back.)
    const kept = (state.results ?? []).filter((line) => !/press Post the next save/.test(line));
    const next = { ...state, results: [...kept, ...lines] };
    if (left.length) next.pendingStages = left; else delete next.pendingStages;
    await Promise.resolve(message.update({ content: cardHTML(next), [`flags.${MODULE_ID}.${FLAG}`]: next, ...(left.length ? {} : { [`flags.${MODULE_ID}.${FLAG}.-=pendingStages`]: null }) })).catch(() => null);
    const after = stateOf(game.messages?.get?.(message.id) ?? message);
    if ((after?.pendingStages?.length ?? 0) !== left.length) throw new Error("the next save's card is posted, but this card couldn't record it; pressing again won't post a second one.");
    return null;
}

// A condition that lasts "until the end of the monster's next turn" and the
// like: an effect granting it, its duration counted on the monster's turns (as
// the spell module does): 0 rounds when the monster still acts this round, else 1.
// ("target-turn", the item module's bombs: counted on the creature's own turns, and it the effect's origin, so PF2e starts the effect at
// its initiative and ends a turn-start one on its turn.)
// (2026-10-20: duration.escape, an Escape that ends it early — flagged for scripts/escape.js; with mode "until-escape", no time of its own.
// recurring: a new save at its turns, src/live/recurring.js — flagged saveEnds for scripts/recurring.js; with no fixed time, until a save ends it.)
async function timedCondition(actor, slug, value, duration, state, { recurring = null } = {}) {
    const template = game.pf2e.ConditionManager.getCondition(slug);
    if (!template) return setCondition(actor, slug, value);
    const combat = state.plan?.exposure === "focus" || state.plan?.special === "fate" || state.plan?.fieldAction === "revel" || state.plan?.snagPenalty ? encounterOf(await fromUuid(state.source.tokenUuid)) : game.combat;
    const timed = duration.mode === "fixed";
    const rounds = timed ? turnRounds(duration, duration.anchor === "target-turn" ? actor.uuid : duration.anchor === "source-turn" ? state.source.actorUuid : null, combat) : -1;
    const origin = duration.anchor === "target-turn" ? actor.uuid : state.source.actorUuid;
    const label = `${template.name}${Number.isFinite(value) ? ` ${value}` : ""}`;
    // (Recheck 45, Ripping Grab: "extends the duration of the monster's Grab until the end of its next turn for all creatures grabbed by it" — this
    // ability's own Grabbed from this creature, on every creature on the scene, renewed in place (its grant kept; nothing deleted); a new one only
    // where it had none. Other effects of the same name or another source untouched.)
    const abilityKey = state.ability.uuid ?? state.ability.name;
    // (Recheck 46: the same rule as the hold's — keyed to this ability, or an unkeyed one of its name, which gets the key as it's renewed.)
    const ownOf = (other) => (other?.itemTypes?.effect ?? []).filter((effect) => effect.flags?.[MODULE_ID]?.timedCondition?.slug === slug && effect.flags[MODULE_ID].timedCondition.sourceActorUuid === state.source.actorUuid && ownGrab(effect, { uuid: abilityKey, name: state.ability.name }));
    const renewed = timed ? { "system.duration.value": rounds, "system.start.value": game.time.worldTime, "system.start.initiative": combat?.started ? combat.combatant?.initiative ?? null : null, [`flags.${MODULE_ID}.timedCondition.ability`]: abilityKey } : null;
    if (state.plan?.renewOwn && renewed) {
        const scene = state.source.tokenUuid ? (await fromUuid(state.source.tokenUuid).catch(() => null))?.parent : null;
        for (const other of new Set([...(scene?.tokens ?? [])].map((token) => token.actor).filter((entry) => entry && entry !== actor))) {
            const theirs = ownOf(other);
            if (theirs.length) await other.updateEmbeddedDocuments("Item", theirs.map((effect) => ({ _id: effect.id, ...renewed })));
        }
    }
    const mine = state.plan?.renewOwn ? ownOf(actor) : [];
    if (mine.length && renewed) { await actor.updateEmbeddedDocuments("Item", mine.map((effect) => ({ _id: effect.id, ...renewed }))); return; }
    await actor.createEmbeddedDocuments("Item", [{
        name: `${state.ability.name}: ${label}`,
        type: "effect",
        img: template.img,
        flags: { [MODULE_ID]: { timedCondition: { slug, sourceActorUuid: state.source.actorUuid, ability: abilityKey }, ...(duration.escape ? { escape: { dc: Number(duration.escape.dc), ...(state.applicationId ? { restraint: state.applicationId } : {}) } } : {}), ...(recurring ? { saveEnds: { ...recurring, slug, what: label }, ability: state.ability.name } : {}) } },
        system: {
            description: { value: `<p>${label} from <strong>${state.ability.name}</strong> (${state.source.name}).${escapeWords(duration.escape)}${recurringNote(recurring)}</p>${state.plan?.conditionNotes?.[slug] ? `<p>${htmlEscape(state.plan.conditionNotes[slug])}</p>` : ""}` },
            duration: timed ? { value: rounds, unit: duration.unit, expiry: duration.expiry ?? "turn-start", sustained: false } : { value: -1, unit: "unlimited", expiry: null, sustained: false },
            start: { value: game.time.worldTime, initiative: combat?.started ? combat.combatant?.initiative ?? null : null },
            context: { origin: { actor: origin, item: state.ability.uuid }, target: { actor: actor.uuid }, roll: null },
            rules: [{ key: "GrantItem", uuid: template._stats?.compendiumSource ?? template.sourceId ?? template.uuid, flag: "condition", allowDuplicate: true, alterations: Number.isFinite(value) ? [{ mode: "override", property: "badge-value", value }] : [], onDeleteActions: { granter: "cascade", grantee: "cascade" } }]
        }
    }]);
}

// Rounds for a duration counted on one creature's turns (its actor's uuid): 0 when it still acts this round ("until the end of its
// turn" also during that turn), else 1; longer ones, or none in the encounter, as given.
function turnRounds(duration, anchorUuid, combat = game.combat) {
    const rounds = Number(duration.value ?? 1);
    if (!anchorUuid || !combat?.started || duration.unit !== "rounds" || rounds > 1) return rounds;
    const position = combat.turns.findIndex((turn) => turn.actor?.uuid === anchorUuid);
    if (position < 0) return rounds;
    return (rounds === 0 && duration.expiry === "turn-end" ? position >= combat.turn : position > combat.turn) ? 0 : 1;
}

// A rule-less or modifier effect counted on the creature's own turns ("target-turn"): PF2e starts an effect at the current turn's
// initiative, so once made its start is the creature's (as the spell module's createNativeEffect does). It has no origin, so PF2e already
// ends a turn-start one on the creature's own turn.
async function anchorToTarget(created, actor, duration, combat = game.combat) {
    if (duration?.anchor !== "target-turn" || !combat?.started) return;
    const initiative = combat.turns.find((turn) => turn.actor?.uuid === actor.uuid)?.initiative;
    const effect = created?.[0];
    if (Number.isFinite(initiative) && effect && effect.system?.start?.initiative !== initiative) await effect.update({ "system.start.initiative": initiative });
}

// A penalty or bonus from the result (Bon Mot's -2 status to Perception and
// Will for 1 minute): a PF2e effect with that FlatModifier, for its duration.
// A PF2e effect item (an effect card's): a copy on the creature, its origin the monster and its ability, so PF2e
// counts "until the start of its next turn" on the monster's turns.
// (2026-10-20: its early end, from the plan's own entry for it — the core passes only its uuid and label: "or until it Escapes (DC 18)", flagged for
// scripts/escape.js; "or until it uses an Interact action …", in its description for the GM.)
// (2026-10-27, the item module's Static Snare: whilePersistent, a damage type — "for as long as the persistent electricity damage lasts":
// flagged so scripts/floors.js ends it with the creature's last persistent damage of that type; with none of it, no Effect.)
function nativeExtras(plan, uuid) {
    const seen = new Set();
    const walk = (node) => {
        if (!node || typeof node !== "object" || seen.has(node)) return null;
        seen.add(node);
        const own = Array.isArray(node.nativeEffects) ? node.nativeEffects.find((entry) => entry?.uuid === uuid && (entry.escape || entry.until || entry.whilePersistent)) : null;
        if (own) return own;
        for (const value of Object.values(node)) {
            const found = walk(value);
            if (found) return found;
        }
        return null;
    };
    return walk(plan);
}

async function nativeEffect(actor, effect, state, degree = null) {
    const template = await fromUuid(effect.uuid).catch(() => null);
    if (!template) return `${actor.name}: ${effect.label ?? "the effect"} wasn't found; apply it by hand.`;
    const source = template.toObject();
    delete source._id;
    const extras = nativeExtras(state.plan, effect.uuid);
    const lasting = extras?.whilePersistent ? String(extras.whilePersistent) : null;
    const label = effect.label ?? source.name ?? "the effect";
    if (lasting && !takesPersistent(actor, lasting)) return `${actor.name} takes no persistent ${lasting} damage, so it doesn't get ${label}`;
    if (extras) {
        const words = `${lasting ? ` It lasts while ${actor.name} takes persistent ${lasting} damage.` : ""}${extras.until ? ` It ends early once ${extras.until} (GM: delete this Effect then).` : ""}${escapeWords(extras.escape)}`;
        source.system.description = { ...(source.system.description ?? {}), value: `${source.system.description?.value ?? ""}<p>${words.trim()}</p>` };
    }
    // A choice of the save's result in the effect (PF2e's "Degree of success" prompt): the target's own, so no prompt.
    for (const rule of source.system?.rules ?? []) {
        if (rule?.key !== "ChoiceSet" || rule.selection !== undefined || !Array.isArray(rule.choices) || !degree) continue;
        const choice = rule.choices.find((entry) => new RegExp(`\\.${degree}$`).test(String(entry?.label ?? "")));
        if (choice) rule.selection = choice.value;
    }
    source._stats = { ...(source._stats ?? {}), compendiumSource: effect.uuid };
    source.system.context = { ...(source.system.context ?? {}), origin: { ...(source.system.context?.origin ?? {}), actor: state.source.actorUuid, token: state.source.tokenUuid ?? null, item: state.ability.uuid ?? null } };
    source.flags = { ...(source.flags ?? {}), [MODULE_ID]: { ...(source.flags?.[MODULE_ID] ?? {}), card: true, ...(state.zone ? { zoneOrigin: state.zone } : {}), ...(Number(extras?.escape?.dc) > 0 ? { escape: { dc: Number(extras.escape.dc), ...(state.applicationId ? { restraint: state.applicationId } : {}) } } : {}), ...(lasting ? { whilePersistent: lasting } : {}) } };
    await actor.createEmbeddedDocuments("Item", [source]);
    return lasting ? `${actor.name}'s ${label} lasts while it takes persistent ${lasting} damage` : null;
}

// A note Effect (batch 274): what the module can't play, on the creature as a rule-less Effect that says it (Rescue's "inside the carriage", Arcane
// Harmony's choice for the next spell), lasting as the note says (until removed when it doesn't).
// (Astra's C2 recheck: Whispering Scythe's one soul — the check and the Effect's creation one at a time on the creature that holds it, across
// cards; and the same queue as its Strikes' marks and damage, scripts below.)
const heldKey = (actor) => `held-strike:${actor?.uuid ?? actor?.id}`;
function noteEffect(actor, note, state) {
    return note?.nextStrike ? serially(heldKey(actor), () => makeNoteEffect(actor, note, state)) : makeNoteEffect(actor, note, state);
}
// (Recheck 3: refused — a second soul, or a creation that made nothing — it isn't a change the card says it made: its words, and what to do.)
const notMade = (message) => Object.assign(new Error(message), { blocked: true });
async function makeNoteEffect(actor, note, state) {
    if (!note?.text) return null;
    // (2026-10-27, Static Snare's critical failure: whilePersistent, as a PF2e Effect's — nativeExtras.)
    const lasting = note.whilePersistent ? String(note.whilePersistent) : null;
    if (lasting && !takesPersistent(actor, lasting)) return `${actor.name} takes no persistent ${lasting} damage, so it doesn't get "${note.label ?? "the note"}"`;
    const found = note.saveEnds ? recurringSpec(note.saveEnds, planDC(state)) : null;
    const recurring = found ? { ...found, ...(found.mode === "escalate" ? { mode: "end" } : {}) } : null;
    // (2026-10-27, the item module's Timeflaying Blade: a time the text rolls, duration.valueRoll "1d4" — rolled here, its roll in the chat.)
    const timeRoll = note.duration?.mode === "fixed" && typeof note.duration.valueRoll === "string" && note.duration.valueRoll.trim() ? await new Roll(note.duration.valueRoll).evaluate() : null;
    if (timeRoll) await timeRoll.toMessage({ speaker: ChatMessage.getSpeaker({ actor }), flavor: `${state.ability.name}: ${note.label ?? "its"} time for ${actor.name} (${note.duration.valueRoll} ${note.duration.unit})` });
    const timed = timeRoll ? { ...note.duration, value: Math.max(1, Number(timeRoll.total) || 1) } : note.duration;
    const combat = (state.plan?.special || state.plan?.snagPenalty) ? encounterOf(await fromUuid(state.source.tokenUuid)) : game.combat;
    const duration = timed?.mode === "fixed" ? { value: timed.anchor === "target-turn" ? turnRounds(timed, actor.uuid, combat) : timed.value, unit: timed.unit, expiry: timed.expiry ?? "turn-start", sustained: false } : { value: -1, unit: "unlimited", expiry: null, sustained: false };
    // (2026-10-27: note.escape { dc }, Halcyon Heart's — a successful Escape at that DC ends it too, scripts/escape.js; note.whileInside, a zone's
    // save row's — gone when the creature leaves the zone it came from, scripts/zones.js.)
    const escapeDC = Number(note.escape?.dc) > 0 ? Number(note.escape.dc) : null;
    const inside = note.whileInside && state.zone ? state.zone : null;
    const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
    // (Astra's C2 hold 3: Whispering Scythe's "only one soul at a time" — while one waits, another isn't added.)
    if (note.nextStrike && (actor.itemTypes?.effect ?? []).some((effect) => effect.flags?.[MODULE_ID]?.nextStrike?.ability === state.ability.name && !effect.isExpired && !effect.system?.expired)) throw notMade(`${actor.name} already holds one for ${state.ability.name} — "${note.label ?? "note"}" isn't added (one at a time).`);
    // (Hold 1: the creature's own sheet switch for one of the Effect's roll options already on — PF2e's, left as the GM set it, and said.)
    const switched = switchesOn(actor, note.rules);
    if (switched.length) await noteToGM(actor, null, [escape(switchWords(actor, switched, `what "${note.label ?? "this effect"}" gives`))]);
    const created = await actor.createEmbeddedDocuments("Item", [{
        name: `${state.ability.name}: ${note.label ?? "note"}`,
        type: "effect",
        img: "icons/svg/book.svg",
        // (2026-10-20: a note Effect may carry PF2e's own rules — a misfortune's RollTwice, Concealed while Invisible — then it's a real one; once:
        // for one roll, gone after it, scripts/escape.js.)
        // (2026-10-20: note.saveEnds, a new save at its turns that ends it — src/live/recurring.js, scripts/recurring.js.)
        flags: { [MODULE_ID]: { note: { source: state.source.actorUuid }, ...(note.once ? { once: true } : {}), ...(note.strikeRider ? { strikeRider: { ...note.strikeRider, ability: state.ability.uuid ?? null, abilityName: state.ability.name } } : {}), ...(note.nextStrike ? { nextStrike: { ...note.nextStrike, ability: state.ability.name } } : {}), ...(note.delayedSave ? { delayedSave: { ...note.delayedSave, source: state.source.actorUuid, what: note.label ?? "the effect" }, ability: state.ability.name } : {}), ...(recurring ? { saveEnds: { ...recurring, what: note.label ?? "the effect" }, ability: state.ability.name } : {}), ...(lasting ? { whilePersistent: lasting } : {}), ...(escapeDC ? { escape: { dc: escapeDC, ...(state.applicationId ? { restraint: state.applicationId } : {}) } } : {}), ...(inside ? { whileInside: inside } : {}) } },
        system: {
            description: { value: `<p>${escape(note.text)}${escape(recurringNote(recurring))}</p>${lasting && !/\bpersistent\b/i.test(note.text) ? `<p>It lasts while taking persistent ${escape(lasting)} damage.</p>` : ""}${escapeDC ? `<p>${escape(escapeWords({ dc: escapeDC }).trim())}</p>` : ""}${inside ? "<p>It lasts while it stays inside the area.</p>" : ""}<p>From <strong>${escape(state.ability.name)}</strong> (${escape(state.source.name)}).</p>` },
            duration,
            start: { value: game.time.worldTime, initiative: combat?.started ? combat.combatant?.initiative ?? null : null },
            rules: (Array.isArray(note.rules) ? note.rules : []).filter((rule) => rule && typeof rule.key === "string").map((rule) => structuredClone(rule))
        }
    }]);
    const madeId = Array.isArray(created) ? created[0]?.id : null;
    if (!madeId || !(actor.itemTypes?.effect ?? []).some((effect) => effect.id === madeId)) throw notMade(`${actor.name} didn't get "${note.label ?? "note"}" — its effect wasn't made (another module or a permission refused it); add it by hand from ${state.ability.name}'s words, or use it again.`);
    await anchorToTarget(created, actor, timed, combat);
    if (timeRoll) return `${actor.name}'s "${note.label ?? "note"}" lasts ${duration.value} ${duration.value === 1 ? String(duration.unit).replace(/s$/, "") : duration.unit} (${note.duration.valueRoll} rolled)`;
    return lasting ? `${actor.name}'s "${note.label ?? "note"}" lasts while it takes persistent ${lasting} damage` : null;
}

// (Batch 275, Gauge Potential: a bonus against one creature only — PF2e's TokenMark on that creature's token; attack and damage rolls predicated
// on target:mark, AC and saves on origin:mark.)
// (2026-10-20: modifier.against "others" — "attack rolls against creatures other than you": the source's token marked, the modifier on every
// attack but those against it; modifier.escape, ended by a successful Escape (scripts/escape.js); modifier.until, how it ends early, the GM's.)
async function penaltyEffect(actor, modifier, state, against = null) {
    const others = modifier.against === "others";
    const marked = against ? (await targetOf(state, against)).token ?? null : others ? (await targetOf(state, "source")).token ?? null : null;
    const slug = marked ? `aar-${String(state.ability.name).toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${marked.id}`.toLowerCase() : null;
    const outgoing = /^(?:attack|damage|strike|ranged-attack|melee-attack)/.test(String(modifier.selector));
    const duration = modifier.duration?.mode === "fixed" ? { value: modifier.duration.anchor === "target-turn" ? turnRounds(modifier.duration, actor.uuid) : modifier.duration.value, unit: modifier.duration.unit, expiry: modifier.duration.expiry ?? "turn-start", sustained: false } : { value: -1, unit: "unlimited", expiry: null, sustained: false };
    const sign = modifier.value > 0 ? "+" : "−";
    const what = modifierTarget(modifier, marked?.name ?? state.source.name);
    const ends = modifier.until ? ` It ends early once ${modifier.until} (GM: delete this Effect then).` : "";
    const created = await actor.createEmbeddedDocuments("Item", [{
        name: `${state.ability.name}: ${sign}${Math.abs(modifier.value)} to ${what}${marked && !others ? ` against ${marked.name}` : ""}`,
        type: "effect",
        img: "icons/svg/downgrade.svg",
        flags: { [MODULE_ID]: { modifier: { selector: modifier.selector, source: state.source.actorUuid }, ...(Number(modifier.escape?.dc) > 0 ? { escape: { dc: Number(modifier.escape.dc), ...(state.applicationId ? { restraint: state.applicationId } : {}) } } : {}) } },
        system: {
            description: { value: `<p>${sign}${Math.abs(modifier.value)} ${modifier.type} to ${what}, from <strong>${state.ability.name}</strong> (${state.source.name}).${ends}${escapeWords(modifier.escape)}</p>` },
            duration,
            start: { value: game.time.worldTime, initiative: game.combat?.started ? game.combat.combatant?.initiative ?? null : null },
            rules: slug
                ? [{ key: "TokenMark", slug, uuid: marked.uuid }, { key: "FlatModifier", selector: modifier.selector, type: modifier.type ?? "untyped", value: modifier.value, predicate: [others ? { not: `target:mark:${slug}` } : `${outgoing ? "target" : "origin"}:mark:${slug}`, ...(modifier.predicate ?? [])] }]
                // (Batch 280, Divine Aegis: a modifier only against some effects — its predicate.)
                : [{ key: "FlatModifier", selector: modifier.selector, type: modifier.type ?? "untyped", value: modifier.value, ...(modifier.predicate?.length ? { predicate: modifier.predicate } : {}) }]
        }
    }]);
    await anchorToTarget(created, actor, modifier.duration);
    return null;
}

// Off-guard to one creature only (Feint, Create a Diversion): an effect on the
// creature whose attacks benefit, marking the target's token (PF2e's
// TokenMark, as Hunt Prey does) and making the marked target off-guard to its
// Strikes (melee ones only for Feint), for the duration.
async function scopedOffGuard(state, change) {
    const { actor: attacker } = await targetOf(state, change.scope.attacker);
    const markedId = change.target;
    const { target: marked, token } = await targetOf(state, markedId);
    const offGuard = game.pf2e.ConditionManager.getCondition("off-guard");
    if (!attacker || !token || !offGuard) return `${marked?.name ?? "The target"} is off-guard to ${attacker?.name ?? "one creature"}'s attacks (apply by hand).`;
    const slug = `aar-${state.ability.slug ?? "mark"}-${token.id}`.toLowerCase();
    const duration = change.duration?.mode === "fixed" ? change.duration : { value: 0, unit: "rounds", expiry: "turn-end" };
    const rounds = duration.value === 0 ? 0 : 1;
    // (Astra's C4 recheck, Sudden Throw and Gut Shot: off-guard to that Strike alone — its named weapon, or a thrown ranged one — and spent by it.)
    const only = offGuardOnly(state.plan?.offGuardFor);
    await attacker.createEmbeddedDocuments("Item", [{
        name: `${state.ability.name}: ${marked.name} is off-guard to you`,
        type: "effect",
        img: offGuard.img,
        flags: { [MODULE_ID]: { scopedOffGuard: { target: token.uuid, melee: change.scope.attacks === "melee", uses: change.scope.uses ?? null, ...(only ? { only: only.options } : {}) } } },
        system: {
            description: { value: `<p>${marked.name} is off-guard to your ${only ? (state.plan.offGuardFor.strike ? `${state.plan.offGuardFor.strike} Strike` : "thrown ranged Strike") : change.scope.attacks === "melee" ? "melee Strikes" : "attacks"}${change.scope.uses === 1 ? " (your next one)" : ""}.</p>` },
            duration: { value: rounds, unit: "rounds", expiry: duration.expiry ?? "turn-end", sustained: false },
            start: { value: game.time.worldTime, initiative: game.combat?.started ? game.combat.combatant?.initiative ?? null : null },
            rules: [
                { key: "TokenMark", slug, uuid: token.uuid },
                { key: "EphemeralEffect", affects: "target", selectors: only ? ["strike-attack-roll"] : change.scope.attacks === "melee" ? ["melee-strike-attack-roll"] : ["strike-attack-roll", "spell-attack-roll"], uuid: offGuard._stats?.compendiumSource ?? offGuard.sourceId ?? offGuard.uuid, predicate: [{ or: [`target:mark:${slug}`, `self:mark:${slug}`] }, ...(only ? only.predicate : [])] }
            ]
        }
    }]);
    return null;
}

// The roll options an off-guard limited to one Strike needs: { predicate, options } — options, any one of which spends it.
const THROWN = ["thrown", ...[10, 15, 20, 25, 30, 40, 50, 60, 80, 100].map((feet) => `thrown-${feet}`)].map((trait) => `item:trait:${trait}`);
function offGuardOnly(spec) {
    if (spec?.strike) { const option = `item:slug:${String(spec.strike).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`; return { predicate: [option], options: [[option]] }; }
    if (spec?.thrown) return { predicate: ["item:ranged", { or: THROWN }], options: THROWN.map((option) => ["item:ranged", option]) };
    return null;
}

// A Feint's success lasts for one melee attack: the attacker's next Strike at
// the marked creature (melee, if only melee counts) spends it (active GM only).
async function spendOffGuard(message) {
    const context = message.flags?.pf2e?.context;
    if (context?.type !== "attack-roll" || !context.target?.token) return;
    const attacker = message.actor ?? game.actors.get(message.speaker?.actor);
    const spent = (attacker?.itemTypes?.effect ?? []).filter((effect) => {
        const scoped = effect.flags?.[MODULE_ID]?.scopedOffGuard;
        if (!scoped || scoped.uses !== 1 || scoped.target !== context.target.token) return false;
        if (scoped.only && !scoped.only.some((needed) => needed.every((option) => (context.options ?? []).includes(option)))) return false;
        return !scoped.melee || (context.options ?? []).includes("item:melee");
    });
    if (spent.length) await attacker.deleteEmbeddedDocuments("Item", spent.map((effect) => effect.id));
}

// Disarm: a success weakens the grip (PF2e's own Effect: Disarm (Success), which
// asks which weapon); a critical success knocks the target's weapon out of its hands.
async function disarm(actor, effect, target) {
    if (effect.what === "weaken") {
        const source = await fromUuid("Compendium.pf2e.other-effects.Item.PuDS0DEq0CnaSIFV");
        if (source) await actor.createEmbeddedDocuments("Item", [source.toObject()]);
        return source ? null : `${target.name}'s grip is weakened (−2 to attacks with it; apply by hand).`;
    }
    const weapon = actor.itemTypes.weapon?.filter((item) => item.isHeld && item.category !== "unarmed").sort((a, b) => (b.system.bonus?.value ?? 0) - (a.system.bonus?.value ?? 0))[0];
    if (!weapon) return `${target.name} has no weapon in hand to drop.`;
    await weapon.update({ "system.equipped.carryType": "dropped", "system.equipped.handsHeld": 0 });
    return `${target.name} drops ${weapon.name}`;
}

// A push or pull: the token moves square by square away from (or toward) the
// monster, stopped by walls and the scene's edge (the core's forced movement).
async function forcedMove(state, target, token, change) {
    const mover = game.modules.get(CORE_ID)?.api?.forcedMovement;
    // (Measured from the card's moveFrom token when it has one — postCard's —, else its source.)
    const origin = state.moveFrom ?? state.source.tokenUuid;
    const source = origin ? await fromUuid(origin).catch(() => null) : null;
    if (!mover || !token || !source) return `${target.name}: move the token ${change.distance} feet by hand.`;
    const size = source.parent?.grid?.size ?? canvas.grid.size;
    const point = { x: source.x + Number(source.width ?? 1) * size / 2, y: source.y + Number(source.height ?? 1) * size / 2 };
    const result = await mover.forcedMove(token, { point, direction: change.kind === "pull" ? "toward" : "away", feet: change.distance, stopAt: change.kind === "pull" ? source : null, reason: state.ability.name });
    if (!result.moved) return `${target.name} couldn't be moved (${result.stoppedBy ?? result.reason}).`;
    return result.stoppedBy && result.stoppedBy !== "occupied" ? `${target.name} was stopped by ${result.stoppedBy === "wall" ? "a wall" : result.stoppedBy === "edge" ? "the scene's edge" : "a creature"}.` : null;
}

// What both hits bring, in words: "it is Slowed 1 for 1 round and takes 1d8[persistent,bleed] damage".
function bothHitText(rider) {
    const conditions = (rider.conditions ?? []).map((entry) => `${entry.slug.replace(/^\w/, (letter) => letter.toUpperCase())}${Number.isFinite(entry.value) ? ` ${entry.value}` : ""}${entry.rounds ? ` for ${entry.rounds} round${entry.rounds === 1 ? "" : "s"}` : ""}`);
    const damage = (rider.damage ?? []).map((formula) => `${formula} damage`);
    // (Batch 87, Dual Disarm: a basic action at it; batch 198, Gory Rend: its affliction.)
    return [conditions.length ? `it is ${conditions.join(" and ")}` : null, damage.length ? `it takes ${damage.join(" and ")}` : null, rider.affliction ? `it is exposed to ${rider.affliction} (its card from the sheet)` : null, rider.follow ? `the attacker can attempt to ${rider.follow.replace(/^\w/, (letter) => letter.toUpperCase())} it` : null, rider.strikeDamage ? `it takes extra damage equal to one ${rider.strikeDamage} Strike (roll its damage again)` : null].filter(Boolean).join(", and ");
}

// A condition at least at this value (PF2e's conditions take the higher value, not the sum).
// (2026-10-20) The plan's own DC, for a repeated save whose dc is null: its card's, else its check's fixed one.
const planDC = (state) => Number(state.check?.dc ?? state.plan?.resolution?.check?.against?.value) || null;

// (2026-10-20) An escalating condition's saves (src/live/recurring.js mode "escalate"): a rule-less Effect on the creature that keeps them, flagged
// saveEnds with the condition it steps (scripts/recurring.js); gone with the condition.
async function saveTracker(actor, slug, recurring, state) {
    const label = game.pf2e.ConditionManager.getCondition(slug)?.name ?? slug;
    await actor.createEmbeddedDocuments("Item", [{
        name: `${state.ability.name}: ${label} saves`,
        type: "effect",
        img: "icons/svg/dice-target.svg",
        flags: { [MODULE_ID]: { saveEnds: { ...recurring, condition: slug, what: label }, ability: state.ability.name } },
        system: {
            description: { value: `<p>${label} from <strong>${state.ability.name}</strong> (${state.source.name}).${recurringNote(recurring)}</p>` },
            duration: { value: -1, unit: "unlimited", expiry: null, sustained: false },
            start: { value: game.time.worldTime, initiative: game.combat?.started ? game.combat.combatant?.initiative ?? null : null },
            rules: []
        }
    }]);
}

async function setCondition(actor, slug, value) {
    const existing = actor.itemTypes.condition.find((condition) => condition.slug === slug && condition.active);
    if (existing) {
        if (Number.isFinite(value) && (existing.value ?? 0) < value) await game.pf2e.ConditionManager.updateConditionValue(existing.id, actor, value);
        return;
    }
    await actor.increaseCondition(slug, Number.isFinite(value) ? { value } : {});
}

// (Batch 311) "; a new Fortitude save at the end of each of its turns ends it (DC 34, 1 lower each time)".
function saveEndsText(change) {
    const ends = change.duration?.saveEnds;
    if (!ends) return "";
    const spec = recurringSpec(ends, Number(ends.dc) || null);
    if (spec) return `; ${recurringWords(spec)}`;
    return `; a new ${ends.save ? ends.save[0].toUpperCase() + ends.save.slice(1) : ""} save at the end of each of its turns ends it (DC ${ends.dc}${ends.drop ? `, ${ends.drop} lower each time` : ""})`;
}

function durationText(duration, source, target = null) {
    if (duration.anchor === "target-turn" && target) source = target;
    // Minutes and longer: the time itself ("1 minute"); the monster's turns only count rounds.
    if (duration.unit && duration.unit !== "rounds") return `${duration.value} ${duration.value === 1 ? duration.unit.replace(/s$/, "") : duration.unit}`;
    // (More than a round, batch 28's Golem Antimagic: "until the end of its turn in 6 rounds".)
    if (duration.expiry === "turn-end") return duration.value === 0 ? `until the end of ${source}'s turn` : duration.value > 1 ? `until the end of ${source}'s turn in ${duration.value} rounds` : `until the end of ${source}'s next turn`;
    if (duration.expiry === "turn-start") return `until the start of ${source}'s turn ${duration.value === 1 ? "next round" : `in ${duration.value} rounds`}`;
    return `${duration.value} ${duration.unit}`;
}

// A creature afflicted by a monster's poison or disease: Pseudo Afflictions
// tracks it from the affliction item, as for the spell module's afflictions.
async function handOffAffliction(state, target, actor, data) {
    if (game.modules.get(AFFLICTIONS)?.active !== true) return `${target.name}: Pseudo Afflictions isn't active, so track ${data?.name ?? "the affliction"} by hand (stage ${data?.stage ?? 1}).`;
    const ability = itemOnly(state.ability.uuid ? await fromUuid(state.ability.uuid).catch(() => null) : null);
    const source = await fromUuid(state.source.actorUuid);
    // (Live check of batch 257: an exposure that another ability brings, Spit Venom's jungle drake venom, goes on with the affliction's own item,
    // whose stages Pseudo Afflictions reads; the ability's text has none.)
    const own = (entry) => entry !== ability && String(entry.name ?? "").toLowerCase() === String(data?.name ?? "").toLowerCase() && /Stage\s*1/i.test(entry.system?.description?.value ?? "");
    // (2026-10-27, the item module's Kraken Bottle: an affliction item named by its uuid in the hand-off — a zone's save, whose item isn't it.)
    const named = data?.uuid ? await fromUuid(data.uuid).catch(() => null) : null;
    // (2026-10-29: a card with no item of its own, an environment's or an Effect's save, still asks Pseudo Afflictions by the affliction's name
    // and builds the Effect from the hand-off when it makes nothing.)
    const item = named ?? (data?.name ? source?.items?.find?.(own) : null) ?? ability;
    // (2026-10-27, the item module's Horn of Rust: Pseudo Afflictions finds an affliction by the item's slug, its name, or the DC's label — the
    // affliction's own name in it, "Tetanus DC", when the hand-off names one. When it makes nothing, the card says to track it by hand.)
    const name = data?.name ?? state.ability.name;
    const dc = data?.dc ?? state.check.dc;
    const made = pseudoAfflictionMade(actor, 2000);
    Hooks.callAll(`${AFFLICTIONS}.processMessage`, {
        actor,
        item: item ?? { name, slug: null },
        speaker: { actor: source?.id ?? null },
        flags: { pf2e: { context: { type: "saving-throw", outcome: target.degree, dc: { value: dc, label: `${name} DC` } } } },
        getRollData: () => item?.getRollData?.() ?? {}
    }, {}, game.userId);
    if (await made) return null;
    const held = (actor.itemTypes?.effect ?? []).find((effect) => isPseudoAffliction(effect) && String(effect.name).toLowerCase().includes(String(name).toLowerCase()));
    // (2026-10-29, the item module's Horn of Rust: one Pseudo Afflictions has no Effect for, its own built from the hand-off's stages — src/live/
    // afflictions.js — which Pseudo Afflictions runs from there. Exposed again while it has it: a poison's stage on, as Pseudo Afflictions' own.)
    if (held?.flags?.[MODULE_ID]?.affliction) {
        const next = exposedAgain(held, target.degree);
        if (next) await held.update({ "system.badge.value": next });
        return next ? `${target.name}'s ${held.name} goes to ${held.system?.badge?.labels?.[next - 1] ?? `stage ${next}`}` : `${target.name} already has ${held.name}`;
    }
    if (held) return `${target.name} already has ${held.name}`;
    const conditions = game.pf2e?.ConditionManager;
    const built = pseudoAfflictionSource(data, { name, dc, level: data?.level ?? item?.level ?? item?.system?.level?.value ?? source?.level, img: item?.img ?? null, effectTraits: Object.keys(CONFIG.PF2E?.effectTraits ?? {}), isCondition: (slug) => !conditions?.getCondition || Boolean(conditions.getCondition(slug)), moduleId: MODULE_ID });
    if (built) {
        const [effect] = await actor.createEmbeddedDocuments("Item", [built]);
        if (effect) return `${target.name}: ${effect.name}, ${effect.system?.badge?.labels?.[(Number(effect.system?.badge?.value) || 1) - 1] ?? "stage 1"} (Pseudo Afflictions runs it from here)`;
    }
    return `${target.name}: Pseudo Afflictions has nothing for ${name}; track it by hand (stage ${data?.stage ?? 1}, DC ${dc}).`;
}

// A Pseudo Afflictions Effect: its own flag, or one from its compendium.
const isPseudoAffliction = (item) => item?.type === "effect" && (!!item.flags?.[AFFLICTIONS] || String(item._stats?.compendiumSource ?? item.sourceId ?? "").startsWith(`Compendium.${AFFLICTIONS}.`));

// Whether Pseudo Afflictions makes or changes an Effect on the creature within `ms` (it works on its own hook, unawaited).
function pseudoAfflictionMade(actor, ms) {
    return new Promise((resolve) => {
        const mine = (item) => isPseudoAffliction(item) && (item.parent === actor || item.parent?.uuid === actor.uuid);
        const done = (result) => {
            Hooks.off("createItem", created);
            Hooks.off("updateItem", updated);
            clearTimeout(timer);
            resolve(result);
        };
        const created = (item) => mine(item) && done(true);
        const updated = (item) => mine(item) && done(true);
        Hooks.on("createItem", created);
        Hooks.on("updateItem", updated);
        const timer = setTimeout(() => done(false), ms);
    });
}

// --- Styles ---------------------------------------------------------------------

function injectStyles() {
    if (document.getElementById(`${MODULE_ID}-styles`)) return;
    const style = document.createElement("style");
    style.id = `${MODULE_ID}-styles`;
    style.textContent = `
.pf2e-aar-card header { display: flex; flex-wrap: wrap; gap: 0.25rem 0.5rem; align-items: baseline; margin-bottom: 0.25rem; }
.pf2e-aar-card .aar-check, .pf2e-aar-card .aar-rider { font-size: 0.85em; opacity: 0.8; }
.pf2e-aar-card ul { list-style: none; margin: 0.25rem 0; padding: 0; }
.pf2e-aar-card .aar-target { display: flex; justify-content: space-between; align-items: center; gap: 0.5rem; padding: 0.15rem 0; border-bottom: 1px solid var(--color-border); }
.pf2e-aar-card .aar-target button { flex: 0 0 auto; width: auto; line-height: 1.4; padding: 0 0.5rem; }
.pf2e-aar-card .aar-criticalSuccess { color: var(--color-pf-text-critical-success); font-weight: bold; }
.pf2e-aar-card .aar-success { color: var(--color-pf-text-success); }
.pf2e-aar-card .aar-failure { color: var(--color-pf-text-failure); }
.pf2e-aar-card .aar-criticalFailure { color: var(--color-pf-text-critical-failure); font-weight: bold; }
.pf2e-aar-card .aar-controls { display: flex; flex-wrap: wrap; gap: 0.25rem; margin-top: 0.25rem; }
.pf2e-aar-card .aar-applied li { font-size: 0.9em; }
.pf2e-aar-card .aar-hint { font-size: 0.9em; font-style: italic; }
.pf2e-aar-card .aar-warning { margin: 0.25rem 0; font-size: 0.9em; font-weight: bold; }
.pf2e-aar-card .aar-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem; margin: 0.25rem 0; font-size: 0.9em; }
.pf2e-aar-card .aar-actions button { flex: 0 0 auto; width: auto; line-height: 1.4; padding: 0 0.6rem; }
.pf2e-aar-card .aar-actions button[data-aar-action="move-pick"] { flex: 1 1 100%; width: auto; max-width: 100%; height: auto; min-height: 1.8em; white-space: normal; line-height: 1.3; padding: 0.15rem 0.6rem; }
.pf2e-aar-card .aar-actions button.aar-chosen { font-weight: bold; opacity: 1; outline: 1px solid var(--button-focus-outline-color); }
.pf2e-aar-card .aar-modes { display: flex; flex-wrap: wrap; gap: 0.25rem; }
.pf2e-aar-card .aar-modes button { max-width: 100%; overflow-wrap: anywhere; height: auto; min-height: 1.8em; white-space: normal; line-height: 1.3; }
.pf2e-aar-card .aar-notes { margin: 0.25rem 0; padding-left: 1.1rem; font-size: 0.9em; }
.pf2e-aar-card .aar-cast { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem; }
.pf2e-aar-card .aar-cast label { display: flex; align-items: center; gap: 0.2rem; flex: 0 0 auto; }
.pf2e-aar-card .aar-cast input { width: 3.2rem; }
.pf2e-aar-card .aar-cast button { flex: 1 1 auto; }`;
    document.head.append(style);
}
