// Live play: monsters' reactions (docs/live-play.md; the decisions are in src/live/reactions.js).
//
// While an encounter runs, for monsters in it that can react (alive, no
// "reaction used", nothing keeping them from reacting), the active GM gets a
// whispered offer card when a trigger happens:
// - Reactive Strike: a foe leaves a square in its reach (Foundry's movement
//   path; forced movement doesn't count), makes a ranged attack in its reach,
//   or casts a manipulate spell in its reach. "(Tail Only)" offers that Strike.
// - Twisting Tail and the like: a foe moves in its reach; the Strike takes its penalty.
// - Nimble Dodge and the like (+N AC): after an attack roll on it, when the
//   bonus would change the result.
// - Challenge Fate: after a hit on it, a reroll keeping the worse (PF2e's own reroll).
// - Death Frenzy: a Strike when reduced to 0 HP (at the GM's target).
// - Ferocity: back to 1 HP, wounded +1, when reduced to 0 HP (not at wounded 3).
// - Resilient Form and the like: after a critical hit on it, a flat check that makes it a normal hit (a free
//   action's uses aren't counted here: the GM's).
// - A reaction with a save or other results whose trigger is a hit, a critical hit or damage on it ("The dragon is
//   critically hit with a melee attack", "The bul-gae takes damage"): after the attack roll, or when PF2e applies damage;
//   using it posts the ability's card, on the attacker or the creatures around it (2026-10-10).
// - Retributive Strike (a monster's, the glossary's): when PF2e applies damage to
//   its ally and the creature whose turn it is (taken as the attacker) is a foe,
//   both within 15 feet. Using it gives the ally back what its resistance
//   (2 + the monster's level) would have kept off, then Strikes if in reach.
// - Skitter, Scurry, Flit Back and the like (batch 98): a foe missing, hitting or damaging it, or coming beside it; using it
//   tells the GM how far to move its token. No Escape and the like (batch 99): a foe in its reach moving away, followed.
// Using one marks the monster "Reaction used" until the start of its next turn.

import { distanceFeet, pathPositions } from "../../pf2e-resolution-core/src/model/grid.js";
import { DEGREES, REACTION_KINDS, blocksReactions, reactionCount, reactionOpen, damageNote, degreeOf, degreeWords, higherAC, hitSetsOff, leftReach, offerHTML, onlyStrike, followMove, ownStrikeSetsOff, reactionRounds, withdrawMove } from "../src/live/reactions.js";
import { box, gridOf, inEncounter, runningCombat } from "./auras.js";
import { startZone } from "./zones.js";
import { startConjure } from "./conjure.js";
import { zoneDamagePlan } from "../src/live/zones.js";
import { endRecharge, noteToGM, rechargeWarning, startRecharge } from "./recharge.js";
import { fitsSize } from "../src/live/activity.js";
import { resistEffects } from "../src/live/buff.js";
import { openCard } from "./outstanding.js";
import { serially as queued } from "./serial.js";
import { snagCheck } from "./damage-check.js";
import { playAbility, punishReady, aimedAt, areaRecipients, healSelf, holdState, isActiveGM, registerGMWork, viaActiveGM, postCard, postEffectCard, postModeCard, postSkillCard, sameLevel, targetedEvent, targetedSetsOff, tokensAround } from "./live.js";

const MODULE_ID = "pf2e-automatic-ability-resolution";
const FLAG = "reaction";
// (Batch 137: a reaction's Strike without its Improved Grab, scripts/live.js.)
export const NO_GRAB = "pf2e-automatic-ability-resolution:no-grab";
// PF2e's actor sizes in the words a trigger uses ("A Medium creature").
const SIZE_WORDS = { tiny: "tiny", sm: "small", med: "medium", lg: "large", huge: "huge", grg: "gargantuan" };
const KINDS = REACTION_KINDS;

let compile = () => null;
let queue = Promise.resolve();
const serially = (label, task) => {
    queue = queue.then(task).catch((error) => console.error(`${MODULE_ID} | reaction ${label}`, error));
    return queue;
};

export function setUpReactions({ compileItem }) {
    registerGMWork("reaction", (message, { action, slug, targetUuids, fromUser }) => use(message, action, slug, targetUuids, fromUser));
    compile = compileItem;
    Hooks.on("preUpdateItem", onPreItemUpdate);
    Hooks.on("updateItem", onItemUpdate);
    // (Follow-up audit C3-move-manual: a Step placed by its card sets off nothing.)
    Hooks.on("moveToken", (token, movement, operation) => {
        if (operation?.[MODULE_ID]?.step) return;
        if (isActiveGM()) serially("move", () => onMove(token, movement));
    });
    Hooks.on("createChatMessage", (message) => {
        if (isActiveGM()) serially("message", () => onMessage(message));
    });
    Hooks.on("updateActor", (actor, changed, options) => {
        if (isActiveGM() && changed.system?.attributes?.hp?.value === 0) serially("down", () => onDown(actor));
        // (A creature a monster downed: its reaction to that, You're Next; batch 52.)
        if (isActiveGM() && changed.system?.attributes?.hp?.value === 0) serially("downed", () => onDowned(actor));
        // (Batch 300: a creature dying near a monster that answers it, Consume Soul.)
        if (isActiveGM() && changed.system?.attributes?.hp?.value === 0) serially("nearby death", () => onNearbyDeath(actor));
        // PF2e's damage, with the amount it applied (not its undo).
        if (isActiveGM() && options?.damageTaken > 0 && !options.damageUndo) serially("damaged", () => onDamaged(actor, options.damageTaken, { tempHit: changed.system?.attributes?.hp?.temp !== undefined }));
    });
    // A creature's turn starting (Petrifying Glance), and the encounter starting (Chilling Cry's "rolls initiative"; batch 18).
    Hooks.on("updateCombat", (combat, changed) => {
        if (isActiveGM() && combat.started && ("turn" in changed || "round" in changed)) serially("turn", () => onTurnStart(combat));
        // (A creature ending its turn beside a monster, Biting Snakes; batch 55.)
        if (isActiveGM() && combat.started && ("turn" in changed || "round" in changed)) serially("turn-end", () => onTurnEnd(combat));
    });
    Hooks.on("combatStart", (combat) => {
        if (isActiveGM()) serially("initiative", () => onInitiative(combat));
    });
    // A condition landing on a monster that can negate it (Shake It Off; batch 49).
    Hooks.on("createItem", (item) => {
        if (isActiveGM() && item.type === "condition" && item.actor?.type === "npc") serially("negate", () => onConditionGained(item));
    });
    // A condition ending on a creature (Consume Fear's "A creature within 60 feet loses the Frightened condition"; batch 46).
    Hooks.on("deleteItem", (item) => {
        if (isActiveGM() && item.type === "condition" && item.actor) serially("condition-lost", () => onConditionLost(item));
    });
    Hooks.on("renderChatMessageHTML", (message, html) => wire(message, html));
    for (const element of document.querySelectorAll("[data-message-id]")) {
        const message = game.messages.get(element.dataset.messageId);
        if (message?.flags?.[MODULE_ID]?.[FLAG]) wire(message, element);
    }
}

// --- Who can react ---------------------------------------------------------------

// A monster's reactions the live cards play: [{ item, plan }].
// (2026-12-20, Astra's batch-5 review: every distance between two creatures a reaction measures — guard and ward, siphoner and caster,
// interceptor and ally — is on one level of the scene, else none: Infinity.)
const feetBetween = (a, b, grid) => (sameLevel(a, b) ? distanceFeet(box(a, grid.size), box(b, grid.size), grid) : Infinity);

function reactionsOf(actor) {
    // (A free action with a trigger, such as Cushioned Blow, too.)
    // (Reactive Strike's older name, "Attack of Opportunity", is the same reaction.)
    const same = (plan) => (plan?.builtin === "attack-of-opportunity" ? { ...plan, builtin: "reactive-strike" } : plan);
    // (Not one that can't use reactions: the zombie's Slow; batch 21.)
    if ((actor?.itemTypes?.action ?? []).some((item) => item.system?.actionType?.value === "passive" && compile(item)?.noReactions)) return [];
    // (And a reaction with results of its own whose trigger the module reads: plan.trigger.reaction.)
    return (actor?.itemTypes?.action ?? []).filter((item) => ["reaction", "free"].includes(item.system?.actionType?.value)).map((item) => ({ item, plan: same(compile(item)) }))
        .filter(({ plan, item }) => (KINDS.has(plan?.builtin) && (item.system?.actionType?.value === "reaction" || plan.builtin === "crit-downgrade" || (item.system?.actionType?.value === "free" && plan.free))) || ((item.system?.actionType?.value === "reaction" || plan?.trigger?.free) && plan?.trigger?.reaction && (plan.resolution || plan.builtin)));
}

// Still running, by PF2e's live count (its stored expired flag is only as fresh as the last data preparation).
const running = (effect) => !(effect.remainingDuration?.expired ?? effect.isExpired);
// (Batch 301: Extra Reaction's count a round, and reactions for one thing only — by name, the one it's about to use; null, any.)
// (Batch 302: and those a reaction grants with itself — the grindylow's Reactive Strike, a hardscale's Shield Block.)
const allowances = (actor) => (actor.itemTypes?.action ?? []).filter((item) => ["passive", "reaction"].includes(item.system?.actionType?.value)).map((item) => compile(item)).filter((plan) => plan?.reactions).map((plan) => plan.reactions);
const usedNames = (actor) => actor.itemTypes.effect.filter((effect) => effect.flags?.[MODULE_ID]?.reactionUsed && running(effect)).map((effect) => effect.flags[MODULE_ID].reactionFor ?? null);
const reactionUsed = (actor, name = null) => !reactionOpen(allowances(actor), usedNames(actor), name);
// (Batch 302: how many reactions it has a round and has left — { total, left } — for a creature with more than one.)
export const reactionsLeft = (actor) => reactionCount(allowances(actor), usedNames(actor));
// (Batch 296: whether it can react now — for the reminders, scripts/reminders.js.)
// (Recheck 65: the started encounter this token is in — its combatant matched by the token's full UUID; null otherwise.)
// (Recheck 91/92) Own-Strike reactions whose use was posted but couldn't be recorded on the sheet: not offered again until reload — by the owned
// item's full UUID, so a fresh copy of the same item stays blocked.
const unrecordedUse = new Set();

// (Live check 12-20; recheck 96) PF2e refills a PT1M/PT10M use only on a day's rest — never for an NPC in play. A use this module spent on an
// NPC's reaction carries a timer, flags.<module>.timedUse = { at: world time, value: the count it left }; once that much world time has passed
// (60 s, 600 s) the count returns to its maximum. A count the GM changed since (the hook below, or a count that no longer matches) voids the
// timer: the GM's count stands. Only the module's own writes carry OWN_WRITE.
// (Recheck 97: PT1H too — the Howling Spawn's Putrid Evanescence.)
const TIMED_SECONDS = { PT1M: 60, PT10M: 600, PT1H: 3600 };
const OWN_WRITE = `${MODULE_ID}-timedUse`;
const timedSeconds = (item) => item?.actor?.type === "npc" ? TIMED_SECONDS[item?.system?.frequency?.per] ?? null : null;
const timerOf = (item) => item?.flags?.[MODULE_ID]?.timedUse ?? null;
const readBack = (item) => globalThis.fromUuidSync?.(item.uuid) ?? item;
const warnedOnce = new Set();
// (Recheck 97) Timers voided by a count change the module didn't make — "uuid:at" — never refill, even if their flag couldn't be removed.
const voidedTimers = new Set();
// (Recheck 98: each debit's timer has its own id — two at the same world time are still two.)
const timerKey = (item, timer) => `${item?.uuid}:${timer?.id ?? timer?.at}`;
const newTimerId = () => globalThis.foundry?.utils?.randomID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
const countChanged = (changes) => Boolean(changes && (Object.prototype.hasOwnProperty.call(changes, "system.frequency.value") || (changes.system?.frequency && "value" in changes.system.frequency)));
const warnOnce = (key, text) => { if (warnedOnce.has(key)) return; warnedOnce.add(key); ui.notifications?.warn?.(text); };

// (Recheck 96/97: a frequency count changed by anyone but this module — a GM's restore or spend, the sheet's own Use — voids its timer: in
// the same write where it can (preUpdateItem, on the writer's client), the exact timer marked void at once, and its removal checked after.)
export function onPreItemUpdate(item, changes, options = {}) {
    if (options?.[OWN_WRITE] || !countChanged(changes)) return;
    if (!timerOf(item)) return;
    // (Recheck 98: nothing marked void here — the write may yet be cancelled; the deletion rides in it.)
    if (Object.prototype.hasOwnProperty.call(changes, "system.frequency.value")) changes[`flags.${MODULE_ID}.-=timedUse`] = null;
    else { changes.flags ??= {}; changes.flags[MODULE_ID] = { ...(changes.flags[MODULE_ID] ?? {}), "-=timedUse": null }; }
}
export async function onItemUpdate(item, changes, options = {}) {
    if (options?.[OWN_WRITE] || !countChanged(changes)) return;
    // (Recheck 98: the committed edit left a timer behind — that exact one, by its own id, void here at once.)
    const timer = timerOf(item);
    if (!timer) return;
    voidedTimers.add(timerKey(item, timer));
    if (game.users?.activeGM && game.users.activeGM.id !== game.user?.id) return;
    let cleared = false;
    try {
        await item.update({ [`flags.${MODULE_ID}.-=timedUse`]: null }, { [OWN_WRITE]: true });
        cleared = !timerOf(readBack(item));
    } catch { cleared = false; }
    if (!cleared) warnOnce(`void:${item.uuid}`, `${item.name}: its uses were changed on the sheet, but the module's old use timer couldn't be removed — it won't refill on its own; restore its use by hand when due.`);
}

// (Recheck 96) Its use back once its time has passed — at the offer and at the queued Use. The update and its read-back caught together;
// both fields checked; an incomplete write told to the GM once; a timer that no longer matches the count is only cleared, never refills.
async function refillTimed(item, name = item?.name) {
    const frequency = item?.system?.frequency;
    const timer = timerOf(item);
    if (!timer || !frequency) return;
    const seconds = timedSeconds(item);
    const now = game.time?.worldTime;
    const value = frequency.value;
    const max = Number(frequency.max);
    const stale = !seconds || voidedTimers.has(timerKey(item, timer)) || typeof timer.at !== "number" || typeof timer.value !== "number" || value !== timer.value || !(Number(value) < max);
    if (!stale && (typeof now !== "number" || now - timer.at < seconds)) return;
    const changes = stale ? { [`flags.${MODULE_ID}.-=timedUse`]: null } : { "system.frequency.value": max, [`flags.${MODULE_ID}.-=timedUse`]: null };
    let done = false;
    try {
        await item.update(changes, { [OWN_WRITE]: true });
        const back = readBack(item);
        done = !timerOf(back) && (stale || back?.system?.frequency?.value === max);
    } catch { done = false; }
    if (!done) warnOnce(voidedTimers.has(timerKey(item, timer)) ? `void:${item.uuid}` : `refill:${item.uuid}`, stale
        ? `${name}: its old use timer couldn't be cleared on the sheet — it won't refill on its own; restore its use by hand when due.`
        : `${name}: its use couldn't be restored on the sheet — restore it by hand.`);
}

// (Recheck 91–93, 96) A module-paid use: the count, and on a timed NPC use its timer, written together and read back. Returns whether the
// count was recorded. An unrecorded count blocks the ability until reload; a lost timer is the GM's to reset. The action itself stands.
async function spendUse(item, name) {
    const seconds = timedSeconds(item);
    const now = game.time?.worldTime;
    const left = Number(item?.system?.frequency?.value);
    const timer = seconds && typeof now === "number" ? { at: now, value: Math.max(0, left - 1), id: newTimerId() } : null;
    let recorded = false;
    let timed = false;
    try {
        await item.update({ "system.frequency.value": Math.max(0, left - 1), ...(timer ? { [`flags.${MODULE_ID}.timedUse`]: timer } : {}) }, { [OWN_WRITE]: true });
        const back = readBack(item);
        const raw = back?.system?.frequency?.value;
        // (Recheck 93: only a real number read back counts — null or a blank isn't a recorded 0.)
        recorded = typeof raw === "number" && Number.isFinite(raw) && Number.isFinite(left) && raw <= left - 1;
        const kept = timerOf(back);
        timed = !timer || (kept?.at === timer.at && kept?.value === timer.value && kept?.id === timer.id);
    } catch { recorded = false; }
    if (!recorded) {
        unrecordedUse.add(item.uuid);
        ui.notifications?.warn?.(`${name}: its card is posted, but the use couldn't be recorded on the sheet — mark it spent by hand (it won't be offered again until reload).`);
    } else if (!timed) ui.notifications?.warn?.(`${name}: its use is spent, but its ${seconds >= 600 ? "10-minute" : "1-minute"} timer couldn't be saved — restore the use on its sheet by hand once that time has passed.`);
    return recorded;
}

// (Recheck 96) Its use at the queued Use: refilled if its time has passed; none left, or an unrecorded one, refused before anything happens.
// (Recheck 98) The ability resolved again in the queue: still on that creature, or refused before anything is done or decided.
function stillOwned(item, name, owner) {
    if (!item || (item.actor?.uuid ?? item.parent?.uuid) !== owner?.uuid) throw new Error(`${name} isn't on ${owner?.name ?? "the creature"} any more; nothing was done and the reaction isn't spent.`);
}
// (Recheck 97: with owner — the ability resolved again in the queue must still be on that creature; gone or another's, refused before anything.)
async function useLeft(item, name, { owner = null } = {}) {
    if (owner) stillOwned(item, name, owner);
    if (!item || !Number.isFinite(Number(item.system?.frequency?.value))) return;
    await refillTimed(item, name);
    if (Number(item.system.frequency.value) <= 0 || unrecordedUse.has(item.uuid)) throw new Error(`${name} has no use left; the reaction isn't spent.`);
}

export function encounterOf(token) {
    const doc = token?.document ?? token;
    if (!doc?.uuid) return null;
    return game.combats?.find?.((combat) => combat.started && [...(combat.combatants ?? [])].some((combatant) => (combatant.token?.uuid ?? (combatant.sceneId && combatant.tokenId ? `Scene.${combatant.sceneId}.Token.${combatant.tokenId}` : null)) === doc.uuid)) ?? null;
}
// (Recheck 65: what reactors() asks of a creature before it's offered anything — alive, above 0 HP, a reaction left.)
export const canReact = (actor, name = null) => Boolean(actor) && !actor.isDead && !(actor.hitPoints?.value <= 0) && reactionAvailable(actor, name);
export const reactionAvailable = (actor, name = null) => !(blocksReactions(actor.conditions.active.map((condition) => condition.slug)) || reactionUsed(actor, name));

// Monsters in the encounter on this scene that can react now: [{ token, actor, reactions }].
function reactors(scene, combat, { atZero = false } = {}) {
    const taking = inEncounter(combat);
    const found = [];
    for (const token of scene.tokens) {
        const actor = token.actor;
        if (!actor || actor.type !== "npc" || token.hidden || !taking.has(token.id)) continue;
        if (!atZero && (actor.isDead || actor.hitPoints?.value <= 0)) continue;
        if (blocksReactions(actor.conditions.active.map((condition) => condition.slug)) || reactionUsed(actor)) continue;
        const reactions = reactionsOf(actor);
        if (reactions.length) found.push({ token, actor, reactions });
    }
    return found;
}

// (Batch 64, Tail Smash: what a critical hit may add.)
const CRITICAL_TRIP = "On a critical hit, it can also attempt an Athletics check to Trip the creature.";

const isFoe = (monster, token) => !!token.actor?.isOfType?.("creature") && token.id !== monster.id && !token.hidden && token.disposition !== monster.disposition;

// A trigger's distance in feet: a number, or "reach" — its longest melee reach (Follow-up audit C4).
function withinFeet(actor, within) {
    if (within !== "reach") return Number(within) || 0;
    return Math.max(5, ...meleeStrikes(actor, null).map((strike) => strike.reach));
}

// Its melee Strikes a reaction may use, with their reach: [{ slug, label, reach }].
function meleeStrikes(actor, name) {
    // (A "melee Strike" with no name, batch 63's and Stand Still's: any of them.)
    const only = onlyStrike(name);
    const any = !only || /^(?:null|melee|weapon|melee weapon)$/.test(only);
    return (actor.system.actions ?? [])
        .filter((action) => action.type === "strike" && action.item?.isMelee !== false && !action.item?.isRanged)
        // (Batch 104: "claws" for its "Claw", as the simulator's strikeNamed reads it.)
        .filter((action) => any || action.label.toLowerCase().includes(only) || only.startsWith(action.label.toLowerCase()))
        .map((action) => ({ slug: action.slug, label: action.label, reach: Number(actor.getReach?.({ action: "attack", weapon: action.item })) || 5 }));
}

// --- Triggers -------------------------------------------------------------------

async function onMove(token, movement) {
    const scene = token.parent;
    const combat = scene && runningCombat(scene);
    const waypoints = movement?.passed?.waypoints ?? [];
    // Forced movement and teleports don't trigger reactions.
    // (And a teleport — Foundry's blink — neither.)
    if (!combat || !waypoints.length || waypoints.every((point) => point.action === "displace" || point.action === "blink") || !inEncounter(combat).has(token.id)) return;
    const grid = gridOf(scene);
    const path = pathPositions([movement.origin, ...waypoints], { size: grid.size });
    const squares = path.length - 1;
    if (squares > 0) await snagTrigger(token, combat, "left an adjacent square", path.slice(0, -1));
    for (const { token: monster, actor, reactions } of reactors(scene, combat)) {
        // (Not across the scene's levels — Astra, 2026-12-20.)
        if (!isFoe(monster, token) || !sameLevel(monster, token)) continue;
        // Scurry, Flit Back (batch 98): a foe ending its move beside it, or coming beside it; Opportune Step's only if dazzled or blinded.
        const off = reactions.find(({ plan }) => plan.builtin === "withdraw" && plan.on === "approach" && (!plan.foe || plan.foe.some((slug) => token.actor?.hasCondition?.(slug))));
        if (off) {
            const insides = path.map((at) => distanceFeet(box(monster, grid.size), box(token, grid.size, at), grid) <= 5);
            if (!insides[0] && (off.plan.enters ? insides.some(Boolean) : insides.at(-1))) {
                const move = withdrawMove(off.plan);
                await offer({ kind: "move", item: off.item, monster, actor, target: token, trigger: off.plan.enters ? "came beside it" : "ended its move beside it", note: move.note, move: { label: move.label } });
                continue;
            }
        }
        // No Escape (batch 99): a foe that started in its reach and moved away from it.
        const chase = reactions.find(({ plan }) => plan.builtin === "follow");
        if (chase) {
            const reach = Math.max(5, ...meleeStrikes(actor, null).map((strike) => strike.reach));
            const distances = path.map((at) => distanceFeet(box(monster, grid.size), box(token, grid.size, at), grid));
            if (distances[0] <= reach && distances.at(-1) > distances[0]) {
                const move = followMove(chase.plan);
                // (Its Reactive Strike's offer too, below: the GM picks one.)
                await offer({ kind: "move", item: chase.item, monster, actor, target: token, trigger: "moved away from it", note: move.note, move: { label: move.label } });
            }
        }
        // Tentacle Trip, Ectoplasmic Filaments, Entangling Train: leaving a square within its distance, moving within it, or
        // coming into it (batch 22).
        const own = reactions.find(({ plan }) => {
            const trigger = plan.trigger;
            if (!trigger?.reaction || trigger.event !== "provoke") return false;
            // (Batch 137, Kneecapper: only a creature of the size it names.)
            if (trigger.sizes?.length && !trigger.sizes.includes(SIZE_WORDS[token.actor?.size] ?? token.actor?.size)) return false;
            const radius = provokeRadius(actor, trigger.within);
            const insides = path.map((at) => distanceFeet(box(monster, grid.size), box(token, grid.size, at), grid) <= radius);
            // (Recheck 43, Snatch Up: "leaves the swarm's space" — from sharing its space to sharing none of it, not a step inside it.)
            if (trigger.within === 0 && trigger.triggers.includes("leave")) {
                const area = box(monster, grid.size);
                // (Recheck 44: in height too — a square's height per square of width, from each one's elevation.)
                const feet = (size) => (size / grid.size) * (grid.gridFeet || 5);
                const overlaps = path.map((at) => { const b = box(token, grid.size, at); return b.x < area.x + area.w && area.x < b.x + b.w && b.y < area.y + area.h && area.y < b.y + b.h && b.elevation < area.elevation + feet(area.w) && area.elevation < b.elevation + feet(b.w); });
                return overlaps.some((inside, index) => index > 0 && overlaps[index - 1] && !inside);
            }
            // (Recheck 43, Cloying Pull: "attempts to move away from" it — starting in its reach, each step taking it farther.)
            if (trigger.away) {
                const distances = path.map((at) => distanceFeet(box(monster, grid.size), box(token, grid.size, at), grid));
                // (Recheck 44: any step that starts in its reach and ends farther — 10 → 5 → 10 feet too.)
                return distances.some((feet, index) => index > 0 && distances[index - 1] <= radius && feet > distances[index - 1]);
            }
            return (trigger.triggers.includes("leave") && leftReach(insides)) || (trigger.triggers.includes("move") && insides.some(Boolean)) || (trigger.triggers.includes("enter") && !insides[0] && insides.some(Boolean));
        });
        if (own) {
            // (Batch 248, Cling: within 0 feet — its own space, left.)
            const said = own.plan.trigger.within === 0 ? "left its space" : `moved within ${typeof own.plan.trigger.within === "number" ? `${own.plan.trigger.within} feet` : "its reach"}`;
            await offer({ kind: "card", item: own.item, monster, actor, target: token, trigger: said, free: !!own.plan.trigger.free, note: squares === 1 ? "If this was a Step, it doesn't trigger." : null });
            continue;
        }
        // Telekinetic Defense, Wing Rebuff (batch 54): a creature coming within its distance (or its Strike's reach), a Strike at it.
        const approach = reactions.find(({ plan }) => plan.builtin === "reaction-strike" && plan.triggers?.includes("approach"));
        // (Batch 151, Toss: its Shove at a creature coming into its reach.)
        if (approach?.plan.skill) {
            // (Batch 263, Dread Gaze: within its own distance, 30 feet.)
            const radius = approach.plan.within ?? provokeRadius(actor);
            const insides = path.map((at) => distanceFeet(box(monster, grid.size), box(token, grid.size, at), grid) <= radius);
            if (!insides[0] && insides.some(Boolean)) {
                await offer({ kind: "skill", item: approach.item, monster, actor, target: token, trigger: `came within ${radius} feet`, skill: { slug: approach.plan.skill, shift: (approach.plan.bonus ?? 0) - (approach.plan.penalty ?? 0) }, note: approach.plan.note ?? null });
                continue;
            }
        } else if (approach) {
            const strikes = (actor.system.actions ?? []).filter((action) => action.type === "strike" && action.label.toLowerCase().includes(approach.plan.strike))
                .map((action) => ({ slug: action.slug, label: action.label, reach: Number(actor.getReach?.({ action: "attack", weapon: action.item })) || 5 }));
            const radius = approach.plan.within ?? Math.max(5, ...strikes.map((strike) => strike.reach));
            const insides = path.map((at) => distanceFeet(box(monster, grid.size), box(token, grid.size, at), grid) <= radius);
            if (strikes.length && !insides[0] && insides.some(Boolean)) {
                // (Batch 105, Clawed Feet: only while it flies or swims, at a creature below it.)
                await offer({ kind: "strike", item: approach.item, monster, actor, target: token, strikes, penalty: approach.plan.penalty ?? 0, trigger: `came within ${radius} feet`, note: approach.plan.disrupts ? "If it Pushes the creature, the move is disrupted." : approach.plan.while ? `Only while it's ${approach.plan.while}, at a creature that moved below it.` : null });
                continue;
            }
        }
        // (Batch 105: Reflexive Grab, Clutching Armor — a creature leaving its reach, its Grapple.)
        const grip = reactions.find(({ plan }) => plan.builtin === "reaction-strike" && plan.skill && plan.triggers?.includes("leave"));
        if (grip) {
            const insides = path.map((at) => distanceFeet(box(monster, grid.size), box(token, grid.size, at), grid) <= provokeRadius(actor));
            if (leftReach(insides)) {
                await offer({ kind: "skill", item: grip.item, monster, actor, target: token, trigger: "moved away from it", skill: { slug: grip.plan.skill, shift: (grip.plan.bonus ?? 0) - (grip.plan.penalty ?? 0) }, note: squares === 1 ? "If this was a Step, check that its trigger allows it." : null });
                continue;
            }
        }
        for (const { item, plan } of reactions) {
            // (Batch 137, Tail Trip: a Strike at a creature leaving its reach.)
            const leaves = plan.builtin === "reactive-strike" || (plan.builtin === "reaction-strike" && !plan.skill && !plan.triggers?.includes("move") && plan.triggers?.includes("leave"));
            const movesTrigger = leaves || (plan.builtin === "reaction-strike" && plan.triggers?.includes("move"));
            if (!movesTrigger) continue;
            // (Batch 68, Snap Shot: a distance in feet, its Strike by name, ranged too.)
            const strikes = plan.teleport ? meleeStrikes(actor, `(${plan.strike} only)`).map((strike) => ({ ...strike, reach: plan.within ?? strike.reach }))
                : plan.within && plan.builtin === "reaction-strike"
                ? (actor.system.actions ?? []).filter((action) => action.type === "strike" && action.label.toLowerCase().includes(plan.strike)).map((action) => ({ slug: action.slug, label: action.label, reach: plan.within }))
                : meleeStrikes(actor, plan.builtin === "reaction-strike" ? `(${plan.strike} only)` : item.name);
            if (!strikes.length) continue;
            const reach = Math.max(...strikes.map((strike) => strike.reach));
            const insides = path.map((at) => distanceFeet(box(monster, grid.size), box(token, grid.size, at), grid) <= reach);
            // Reactive Strike: leaving a square in reach. Twisting Tail: a move action in reach.
            const triggered = leaves ? leftReach(insides) : insides.some(Boolean);
            if (!triggered) continue;
            await offer({
                kind: "strike", item, monster, actor, target: token, strikes, penalty: plan.penalty ?? 0,
                // (Batch 244: a teleport first, Lurking Death's — within its distance, not its reach.)
                trigger: leaves ? "left a square in its reach" : plan.teleport ? `moved within ${plan.within} feet of it` : "moved in its reach",
                note: [plan.only ? `Only at ${plan.only}.` : null, squares === 1 ? "If this was a Step, it doesn't trigger." : null, plan.disrupts === "critical" ? "If the Strike is a critical hit, the move is disrupted." : plan.disrupts ? "If the Strike hits, the action is disrupted." : null, plan.criticalTrip ? CRITICAL_TRIP : null, plan.note ?? null].filter(Boolean).join(" ") || null
            });
            break;
        }
    }
}

// Keep the Strike and its matching HP loss in the same serialized chat stream.
// A second attack closes the window, including a miss or a ranged Strike.
const painfulHits = new WeakMap();
async function woundTrigger(message, token, combat, context, origin) {
    if (context?.type === "attack-roll" || context?.type === "spell-attack-roll") {
        painfulHits.delete(token);
        if (context.type !== "attack-roll" || !origin?.uuid || !context.target?.token ||
            !["success", "criticalSuccess"].includes(context.outcome) ||
            !(context.options?.includes("item:melee") || context.domains?.includes("melee-attack-roll"))) return;
        const owner = reactors(token.parent, combat).find(r => r.token === token);
        const wound = owner?.reactions.find(r => r.plan.painfulWound);
        if (!wound) return;
        const target = token.parent.tokens.find(t => t.uuid === context.target.token);
        if (target?.actor && (!context.target.actor || target.actor.uuid === context.target.actor))
            painfulHits.set(token, { combat, round: combat.round, turn: combat.turn, source: token.actor.uuid,
                victim: target.actor.uuid, target: target.uuid, weapon: origin.uuid, item: wound.item.uuid });
    }
    if (context?.type !== "damage-taken" || !origin?.uuid) return;
    const applied = message.flags.pf2e.appliedDamage;
    if (!applied || applied.isHealing || applied.uuid !== token.actor?.uuid) return;
    for (const monster of token.parent.tokens) {
        const hit = painfulHits.get(monster);
        if (!hit || hit.weapon !== origin.uuid || hit.target !== token.uuid || hit.victim !== applied.uuid) continue;
        painfulHits.delete(monster);
        if (hit.combat !== combat || hit.round !== combat.round || hit.turn !== combat.turn || hit.source !== monster.actor?.uuid ||
            !applied.updates?.some(u => ["system.attributes.hp.value", "system.attributes.hp.temp"].includes(u.path) && u.value > 0)) continue;
        const owner = reactors(token.parent, combat).find(r => r.token === monster);
        const wound = owner?.reactions.find(r => r.item.uuid === hit.item && r.plan.painfulWound);
        if (wound) await offer({ kind: "card", item: wound.item, monster, actor: owner.actor, target: token,
            trigger: "took damage from its melee Strike", encounter: combat });
    }
}

async function snagTrigger(token, combat, trigger, positions = [null]) {
    const grid = gridOf(token.parent);
    for (const { token: monster, actor, reactions } of reactors(token.parent, combat)) {
        const snag = reactions.find(r => r.plan.snagPenalty);
        if (!snag || actor.uuid === token.actor?.uuid || !sameLevel(monster, token)) continue;
        if (positions.some(at => distanceFeet(box(monster, grid.size), box(token, grid.size, at ?? undefined), grid) <= 5))
            await offer({ kind: "card", item: snag.item, monster, actor, target: token, trigger, encounter: combat });
    }
}

// Match the posted action, not a later damage or save message. A verbal
// component can be suppressed, so even a spell post needs confirmation.
async function disruptOffers(message, token, combat, context, origin) {
    if (context?.type && !["action","spell-cast","skill-check"].includes(context.type)) return;
    const action = message.item;
    const spell = (origin?.type ?? action?.type) === "spell" && context?.type !== "skill-check";
    const traits = [...(action?.system?.traits?.value ?? []), ...(context?.traits ?? []).map(t => t.name ?? t)];
    const beyond = (action?.slug ?? action?.system?.slug) === "communicate-from-beyond" ||
        action?.name === "Communicate from Beyond" || context?.options?.includes("action:communicate-from-beyond");
    const vocal = spell || traits.some(t => t === "linguistic" || t === "vocal");
    if (!beyond && !vocal) return;
    for (const {token:monster, actor, reactions} of reactors(token.parent,combat)) {
        if (actor.uuid === token.actor?.uuid || !sameLevel(monster,token)) continue;
        for (const {item,plan} of reactions) {
            if (!(beyond && plan.fieldAction === "beyond" || vocal && plan.fieldAction === "stifle")) continue;
            if (feetBetween(monster,token,gridOf(token.parent)) > plan.recipient.within) continue;
            await offer({ kind:"card", item, monster, actor, target:token, encounter:combat, confirm:plan.question,
                trigger: beyond ? "attempted to Communicate from Beyond" : "attempted a vocal action or spell" });
        }
    }
}

async function onMessage(message) {
    if (message.flags?.[MODULE_ID]) return;
    const context = message.flags?.pf2e?.context;
    const origin = message.flags?.pf2e?.origin;
    const token = message.token;
    const scene = token?.parent;
    const combat = scene && runningCombat(scene);
    if (!combat || !inEncounter(combat).has(token.id)) return;
    await disruptOffers(message, token, combat, context, origin);
    if (["attack-roll", "spell-attack-roll", "damage-taken"].includes(context?.type))
        await woundTrigger(message, token, combat, context, origin);
    const rangedAttack = ["attack-roll", "spell-attack-roll"].includes(context?.type) &&
        (context.options?.includes("item:ranged") || context.domains?.includes("ranged-attack-roll"));
    const actionTraits = !context?.type || ["spell-cast", "action"].includes(context.type)
        ? message.item?.system?.traits?.value ?? [] : context.type === "skill-check" ? (context.traits ?? []).map(t => t.name ?? t) : [];
    if (rangedAttack || actionTraits.some(t => ["manipulate", "move"].includes(t)))
        await snagTrigger(token, combat, rangedAttack ? "made a ranged attack" : "used a manipulate or move action");
    if (["failure", "criticalFailure"].includes(context?.outcome) &&
        ["attack-roll", "spell-attack-roll", "saving-throw", "skill-check"].includes(context.type)) {
        for (const { token: monster, actor, reactions } of reactors(scene, combat)) {
            const punish = reactions.find(entry => entry.plan.hitAction === "punish");
            if (punish && actor.uuid !== token.actor?.uuid && punishReady(monster, token))
                await offer({ kind: "card", item: punish.item, monster, actor, target: token, trigger: "failed a roll within its reach" });
        }
    }
    // A mental effect aimed at it (Entropic Feedback; 2026-10-10, batch 17): its card on the creature that aimed it, on Use.
    const event = await targetedEvent(message);
    if (event) {
        const mine = reactors(scene, combat).find((entry) => entry.token.id === event.defender.id);
        // (Batch 300, Shielding Stone: an attack only, from at least that far away.)
        const apart = mine ? feetBetween(mine.token, event.attacker, gridOf(scene)) : 0;
        const entry = mine && isFoe(mine.token, event.attacker) ? mine.reactions.find(({ plan }) => plan.trigger?.reaction && targetedSetsOff(plan.trigger, event) && !(plan.trigger.from && apart < plan.trigger.from)) : null;
        // (Recheck 63: a verbal component the module can't see, asked before anything's spent.)
        if (entry) await offer({ ...(entry.plan.trigger.verbal ? { confirm: "Did it have a verbal component?" } : {}), kind: "card", item: entry.item, monster: mine.token, actor: mine.actor, target: event.attacker, trigger: `aimed ${event.spell ? "a spell" : "an effect"} at it (${event.traits.filter((trait) => entry.plan.trigger.traits?.includes(trait)).join(", ") || "spell"})`, free: !!entry.plan.trigger.free });
        // (Trigger family, Spellblock Ledger: a spell aimed at it — its flat check; a success, the spell's effects on it ignored; recharging, not offered.)
        const absorb = mine && event.spell && isFoe(mine.token, event.attacker) ? mine.reactions.find(({ item, plan }) => plan.builtin === "spell-absorb" && !rechargeWarning(mine.actor, item.name)) : null;
        // (Recheck 72: one offer per casting — PF2e's cast message where the roll names it; otherwise that spell in this turn (two castings of one
        // spell in one turn read as one); a casting already offered, used or declined, isn't offered again.)
        const origin = message.flags?.pf2e?.origin ?? {};
        // (Recheck 73: the fallback keyed on this encounter's turn and the caster's token — a shared spell item is each caster's own.)
        const castKey = origin.messageId ? `cast:${origin.messageId}` : origin.uuid ? `spell:${origin.uuid}:${event.attacker?.uuid ?? event.attacker?.id ?? "?"}:${combat.id}:${combat.round}:${combat.turn}` : `roll:${message.id}`;
        const offeredBefore = absorb && (game.messages?.contents ?? []).some((entry) => { const offered = entry.flags?.[MODULE_ID]?.[FLAG]; return offered?.kind === "flat" && offered.attack?.castKey === castKey && offered.monster?.tokenUuid === mine.token.uuid; });
        const spellName = message.item?.name ?? origin.name ?? null;
        if (absorb && !offeredBefore) await offer({ kind: "flat", item: absorb.item, monster: mine.token, actor: mine.actor, target: event.attacker, trigger: spellName ? `aimed ${spellName} at it` : "aimed a spell at it", note: `It rolls a DC ${absorb.plan.dc} flat check; on a success, the spell's effects on it are absorbed. It recharges in ${absorb.plan.recharge} rounds either way.`, attack: { messageId: message.id, dc: absorb.plan.dc, success: `success. The spell is absorbed: ignore its effects on ${mine.token.name}.`, failure: "failure. The spell affects it as normal.", recharge: absorb.plan.recharge, castKey }, encounter: combat });
        // (Batch 193, Divert Essence: a spell aimed at it — resistance to spells equal to the spell's rank, until the start of its next turn.)
        const divert = mine && event.spell && isFoe(mine.token, event.attacker) ? mine.reactions.find(({ plan }) => plan.builtin === "resist-damage" && plan.spell) : null;
        if (divert) {
            const rank = await spellRankOf(message);
            await offer({ kind: "resist", item: divert.item, monster: mine.token, actor: mine.actor, target: event.attacker, trigger: "aimed a spell at it", note: rank ? `Resistance ${rank} (the spell's rank) to damage from spells until the start of its next turn.` : "Resistance to damage from spells equal to the spell's rank, until the start of its next turn: the GM sets it.", retribution: { ally: { actorUuid: mine.actor.uuid, name: mine.token.name }, restore: 0, rank, spells: true } });
        }
        // Superconductor (batch 57): an attack or a spell aimed at it, its Strike back at the attacker at any range.
        const attack = event.spell || event.traits.includes("attack") || ["attack-roll", "spell-attack-roll"].includes(context?.type);
        const conductor = mine && attack && isFoe(mine.token, event.attacker) ? mine.reactions.find(({ plan }) => plan.builtin === "reaction-strike" && plan.triggers?.includes("targeted")) : null;
        // (Batch 104, Shoot First: "a firearm Strike", any firearm it has.)
        const firearm = (action) => conductor.plan.strike === "firearm" && action.item?.isRanged && (action.item?.group === "firearm" || /\b(?:pistol|musket|rifle|arquebus|blunderbuss|pepperbox|firearm|gun)\b/i.test(action.label));
        const strikes = conductor ? (mine.actor.system.actions ?? []).filter((action) => action.type === "strike" && (action.label.toLowerCase().includes(conductor.plan.strike) || firearm(action))).map((action) => ({ slug: action.slug, label: action.label })) : [];
        // (Live check of batch 258, Roiling Rebuke: only within its distance, "within 120 feet"; a hit disrupts the triggering action.)
        const grid = gridOf(scene);
        const near = !conductor?.plan.within || feetBetween(mine.token, event.attacker, grid) <= conductor.plan.within;
        const disrupting = conductor?.plan.disrupts === "critical" ? "Before the triggering action: on a critical hit, that action is disrupted (ignore its result)." : conductor?.plan.disrupts ? "Before the triggering action: on a hit, that action is disrupted (ignore its result)." : null;
        if (strikes.length && near) await offer({ kind: "strike", item: conductor.item, monster: mine.token, actor: mine.actor, target: event.attacker, strikes, penalty: conductor.plan.penalty ?? 0, trigger: `aimed ${event.spell ? "a spell" : "an attack"} at it`, note: [disrupting, conductor.plan.within ? `Only within ${conductor.plan.within} feet.` : "At any range."].filter(Boolean).join(" ") });
    }
    // (Batch 65: a failed Escape from a monster that answers it; batch 81: one it makes harder. PF2e rolls the Escape with the best of
    // Acrobatics, Athletics and an unarmed attack: a skill check or an attack roll.)
    if (["skill-check", "attack-roll"].includes(context?.type) && (context.options ?? []).includes("action:escape")) await escapeAnswers(message, context, scene, combat, token);
    // (Batch 193, Ray Displacement: a spell attack roll that hit it, rerolled keeping the worse. PF2e 8.5 types a spell's attack roll
    // "attack-roll", with the option "item:type:spell".)
    const spellAttack = context?.type === "spell-attack-roll" || (context?.type === "attack-roll" && (context.options ?? []).includes("item:type:spell"));
    if (spellAttack && ["success", "criticalSuccess"].includes(context.outcome)) await spellAttackAnswers(message, context, scene, combat, token);
    // (Trigger family, Redirect Magic: its own successful save against a foe's spell, or a foe's spell attack at it that missed — before the
    // attack-roll path returns. Recheck 79.)
    if (["saving-throw", "attack-roll", "spell-attack-roll"].includes(context?.type)) await redirectAnswer(message, context, scene, combat, token);
    if (context?.type === "attack-roll") {
        const ranged = (context.options ?? []).includes("item:ranged") || (context.domains ?? []).includes("ranged-attack-roll");
        if (ranged) await reachTrigger(scene, combat, token, "made a ranged attack in its reach", "ranged");
        if (ranged) await provokeTrigger(scene, combat, token, "ranged", "made a ranged attack");
        await defend(message, context, scene, combat, token);
        await guardAlly(message, context, scene, combat, token);
        await ownStrike(message, context, scene, combat, token);
        await strikeAnswers(context, scene, combat, token);
        await allyHitAnswers(context, scene, combat, token);
        await withdrawAnswers(context, scene, combat, token);
        await redirectAnswers(context, scene, combat, token);
        await hitBackAnswers(context, token);
        await critAnswers(context, scene, combat, token);
        if (context.outcome === "criticalFailure") await mishapAnswers(scene, token, "critically failed a Strike", context.target?.token ? fromUuidSync(context.target.token)?.id ?? null : null);
        return;
    }
    // A failed saving throw (batch 53): Golden Luck, Word of Wisdom, Cat's Luck.
    if (context?.type === "saving-throw" && ["failure", "criticalFailure"].includes(context.outcome)) await saveAnswers(message, context, scene, combat, token);
    // (A skill check that's an attack, Trip or Grapple: Tail Lash's other trigger, batch 38.)
    if (context?.type === "skill-check" && (context.traits ?? []).map((trait) => trait?.name ?? trait).includes("attack")) await strikeAnswers(context, scene, combat, token, { skill: true });
    // (Batch 137, Sweeping Hook: its own Trip that succeeded, its Strike at the creature it tripped.)
    if (context?.type === "skill-check" && (context.options ?? []).includes("action:trip") && ["success", "criticalSuccess"].includes(context.outcome)) await trippedAnswer(context, scene, combat, token);
    // A spell cast (its card, which PF2e 8.5 marks "spell-cast"; not its rolls), with the manipulate trait.
    const castTraits = (context?.type === "spell-cast" || !context?.type) && origin?.type === "spell" ? (message.item?.system?.traits?.value ?? []) : null;
    // (Batch 104, Spell Interception: any spell cast in its reach, its Strike; a hit disrupts the spell.)
    if (castTraits) await castInterception(scene, combat, token);
    // (Batch 265, Elegy of the Faithless: any spell cast near it, of its tradition when it names one.)
    // (Recheck 63: the tradition PF2e recorded on the cast first, then its spellcasting entry's; otherwise asked.)
    if (castTraits) await provokeTrigger(scene, combat, token, "cast", "cast a spell", { tradition: message.flags?.pf2e?.casting?.tradition ?? message.item?.spellcasting?.tradition ?? null });
    // (Batch 195, Siphon Life: a healing spell cast near it.)
    if (castTraits?.includes("healing")) await healSiphonAnswers(scene, combat, token);
    if (castTraits?.includes("manipulate")) {
        await reachTrigger(scene, combat, token, "cast a manipulate spell in its reach", "manipulate");
        await provokeTrigger(scene, combat, token, "manipulate", "cast a manipulate spell");
    }
    // A concentrate action: a spell with the trait, or a check with it (Demoralize; batch 22).
    if (castTraits?.includes("concentrate") || (context?.type === "skill-check" && (context.traits ?? []).map((trait) => trait?.name ?? trait).includes("concentrate"))) {
        await provokeTrigger(scene, combat, token, "concentrate", castTraits ? "cast a concentrate spell" : "used a concentrate action");
        // (Batch 227: the reaction Strikes that name a concentrate action, never Reactive Strike.)
        await reachTrigger(scene, combat, token, castTraits ? "cast a concentrate spell" : "used a concentrate action", "concentrate", { own: true });
    }
    // (Batch 225: an auditory action — a spell with the trait, or a check with it, Demoralize — and a healing one, a spell or Battle Medicine: the
    // reaction Strikes that say so (Auditory Swipe, Disruptive Screech, Clinch Victory), not Reactive Strike.)
    const checkTraits = context?.type === "skill-check" ? (context.traits ?? []).map((trait) => trait?.name ?? trait) : [];
    // (Batch 254, Objection!: a linguistic action too.)
    // (Batch 287, Protect the Scene: an emotion action — Demoralize, an emotion spell.)
    for (const [kind, words] of [["auditory", "used an auditory action"], ["healing", "used a healing action"], ["linguistic", "used a linguistic action"], ["emotion", "used an emotion action"]]) {
        if (!castTraits?.includes(kind) && !checkTraits.includes(kind)) continue;
        await reachTrigger(scene, combat, token, words, kind, { own: true });
        await provokeTrigger(scene, combat, token, kind, words);
    }
}

// Tail Lash, Avenging Bite, Violent Retort (batch 38): a Strike in its reach (or a skill check that's an attack), an attack on one of
// its allies, a critical hit on it; a Strike at it, a critically failed one (batch 57): its reaction Strike, offered at the creature.
// Tail Lash's hit: the GM lowers the roll.
async function strikeAnswers(context, scene, combat, attacker, { skill = false } = {}) {
    const grid = gridOf(scene);
    const targetToken = context.target?.token ? fromUuidSync(context.target.token) : null;
    for (const { token: monster, actor, reactions } of reactors(scene, combat)) {
        if (!isFoe(monster, attacker) || !sameLevel(monster, attacker)) continue;
        for (const { item, plan } of reactions) {
            if (plan.builtin !== "reaction-strike") continue;
            const triggers = plan.triggers ?? [];
            const onIt = targetToken?.id === monster.id;
            const onAlly = !!targetToken && targetToken.id !== monster.id && targetToken.disposition === monster.disposition;
            const why = triggers.includes(skill ? "skill" : "strike") ? (skill ? "attempted an attack check in its reach" : "made a Strike in its reach")
                : !skill && triggers.includes("ally-attacked") && onAlly ? "attacked its ally"
                : !skill && triggers.includes("critical-hit") && onIt && context.outcome === "criticalSuccess" ? "critically hit it"
                // (Batch 88: a melee hit on it, Absorb Weapon's.)
                : !skill && triggers.includes("hit") && onIt && ["success", "criticalSuccess"].includes(context.outcome) && !(context.options ?? []).includes("item:ranged") ? "hit it with a melee Strike"
                // (Batch 57: Cutting Rebuke, Bite Back; Opportune Bite, Gnawing Retort.)
                // (Batch 104, Knowing Glance: a melee Strike only.)
                // (Batch 227: a ranged attack only.)
                : !skill && triggers.includes("attacked") && onIt && !(plan.melee && (context.options ?? []).includes("item:ranged")) && !(plan.rangedAttack && !(context.options ?? []).includes("item:ranged")) ? "made a Strike against it"
                : !skill && triggers.includes("critical-miss") && onIt && context.outcome === "criticalFailure" ? "critically failed a Strike against it"
                // (Batch 63: a failed or critically failed one.)
                : !skill && triggers.includes("missed") && onIt && ["failure", "criticalFailure"].includes(context.outcome) ? `${context.outcome === "failure" ? "failed" : "critically failed"} a Strike against it`
                // (Batch 66, Counterattack: an attack from beside it while it's concealed; the GM checks the flat check failed.)
                : !skill && triggers.includes("concealed-miss") && onIt && (actor.hasCondition?.("concealed") || actor.hasCondition?.("hidden")) ? "attacked it while it's concealed" : null;
            if (!why) continue;
            const distance = feetBetween(monster, attacker, grid);
            // (Batch 88: a basic maneuver in place of the Strike, at a creature in its reach.)
            if (plan.skill) {
                // (Batch 227: a Demoralize reaches 30 feet.)
                if (distance > (plan.skill === "demoralize" ? 30 : provokeRadius(actor))) continue;
                await offer({ kind: "skill", item, monster, actor, target: attacker, trigger: why, skill: { slug: plan.skill, shift: (plan.bonus ?? 0) - (plan.penalty ?? 0) }, note: plan.release ? "If the Strike was with a melee weapon, the attacker can let go of it to make the Grapple fail." : plan.note ?? null });
                break;
            }
            const strikes = meleeStrikes(actor, `(${plan.strike} only)`).filter((strike) => distance <= strike.reach);
            if (!strikes.length) continue;
            // (Batch 122, Reactive Splash: only an attack of the damage types it names.)
            const typed = plan.damageTypes?.length ? `Only if the attack deals ${plan.damageTypes.join(", ")} damage.` : null;
            await offer({ kind: "strike", item, monster, actor, target: attacker, strikes, penalty: plan.penalty ?? 0, trigger: why, note: [typed, plan.note ?? null, plan.grab ? "If it hits, the creature is Grabbed." : plan.disrupts === "critical" ? "On a critical hit, the triggering action is disrupted." : plan.ward ? "Only if the creature attacked is the one it guards." : plan.hinders ? `If the Strike hits, the triggering roll takes a –${plan.hinders} circumstance penalty: lower its result by ${plan.hinders}.` : plan.fortune ? "Roll the attack twice and take the better result (a fortune effect)." : triggers.includes("concealed-miss") ? "Only if the attack missed because of its concealment (a failed flat check)." : null].filter(Boolean).join(" ") || null });
            break;
        }
    }
}

// One of its allies hitting a creature in its reach with a melee Strike (batch 94, Opportune Backstab): its Strike offer at that creature.
async function allyHitAnswers(context, scene, combat, attacker) {
    if (!["success", "criticalSuccess"].includes(context.outcome) || (context.options ?? []).includes("item:ranged")) return;
    const target = context.target?.token ? fromUuidSync(context.target.token) : null;
    if (!target) return;
    const grid = gridOf(scene);
    for (const { token: monster, actor, reactions } of reactors(scene, combat)) {
        if (monster.id === attacker.id || monster.disposition !== attacker.disposition || !isFoe(monster, target) || !sameLevel(monster, target)) continue;
        const entry = reactions.find(({ plan }) => plan.builtin === "reaction-strike" && plan.triggers?.includes("ally-hit"));
        if (!entry) continue;
        // (Batch 228: only after another of its kind's Strike of that name — the same actor name, the Strike's item slug.)
        const slugs = (context.options ?? []).filter((option) => option.startsWith("item:slug:"));
        if (entry.plan.kin && (String(attacker.actor?.name ?? "").replace(/\s*\(\d+\)$/, "") !== String(actor.name ?? "").replace(/\s*\(\d+\)$/, "") || (entry.plan.allyStrike && slugs.length && !slugs.some((option) => option.includes(entry.plan.allyStrike))))) continue;
        const distance = feetBetween(monster, target, grid);
        const strikes = meleeStrikes(actor, `(${entry.plan.strike} only)`).filter((strike) => distance <= strike.reach);
        if (strikes.length) await offer({ kind: "strike", item: entry.item, monster, actor, target, strikes, penalty: entry.plan.penalty ?? 0, trigger: `was hit by ${attacker.name}`, note: entry.plan.note ?? null });
    }
}

// A melee Strike on it that misses, hits, or is made at all (batch 98: Skitter, Skittish, Bolt): its offer to move off.
async function withdrawAnswers(context, scene, combat, attacker) {
    if ((context.options ?? []).includes("item:ranged")) return;
    const target = context.target?.token ? fromUuidSync(context.target.token) : null;
    const mine = target ? reactors(scene, combat).find((entry) => entry.token.id === target.id) : null;
    if (!mine || !isFoe(mine.token, attacker)) return;
    const hit = ["success", "criticalSuccess"].includes(context.outcome);
    const entry = mine.reactions.find(({ plan }) => plan.builtin === "withdraw" && (plan.on === "attacked" || (plan.on === "hit" && hit) || (plan.on === "missed" && ["failure", "criticalFailure"].includes(context.outcome))));
    if (!entry) return;
    const move = withdrawMove(entry.plan);
    await offer({ kind: "move", item: entry.item, monster: mine.token, actor: mine.actor, target: attacker, trigger: entry.plan.on === "missed" ? "missed it with a melee Strike" : hit ? "hit it with a melee Strike" : "made a melee Strike against it", note: move.note, move: { label: move.label } });
}

// A Strike on it that fails or critically fails (batch 171: Sidestep, Glide Aside, Deflective Dodge): its offer to send the attack at another
// creature beside it in the encounter, the attacker rerolling against that one — while there is one.
async function redirectAnswers(context, scene, combat, attacker) {
    const target = context.target?.token ? fromUuidSync(context.target.token) : null;
    const mine = target ? reactors(scene, combat).find((entry) => entry.token.id === target.id) : null;
    if (!mine || !isFoe(mine.token, attacker)) return;
    const entry = mine.reactions.find(({ plan }) => plan.builtin === "redirect-attack");
    if (!entry) return;
    // (Batch 191, Hop-Dodge: as a melee Strike is made at it, whatever it rolled — the Strike goes to the other creature instead.)
    const targeted = entry.plan.when === "targeted";
    if (targeted ? (context.options ?? []).includes("item:ranged") : !["failure", "criticalFailure"].includes(context.outcome)) return;
    // (Batch 286, Bouncy: only a critical failure; any creature in the attack's reach or range from it — any: the encounter's others, the GM's pick.)
    if (entry.plan.when === "critical" && context.outcome !== "criticalFailure") return;
    const grid = gridOf(scene);
    const taking = inEncounter(combat);
    const beside = scene.tokens.filter((token) => token.id !== mine.token.id && token.id !== attacker.id && taking.has(token.id) && !token.hidden && token.actor && (entry.plan.any || feetBetween(mine.token, token, grid) <= 5));
    if (!beside.length) return;
    const besideNames = beside.map((token) => token.name).join(", ");
    if (targeted) return offer({ kind: "move", item: entry.item, monster: mine.token, actor: mine.actor, target: attacker, trigger: "made a melee Strike at it", move: { label: "redirect the Strike" }, note: [`The Strike goes to a creature beside it within the Strike's reach (${besideNames}) instead: ${attacker.name} rolls it against that one, and its result here doesn't count.`, entry.plan.note ?? null].filter(Boolean).join(" ") });
    await offer({ kind: "move", item: entry.item, monster: mine.token, actor: mine.actor, target: attacker, trigger: `${context.outcome === "failure" ? "failed" : "critically failed"} a Strike against it`, move: { label: entry.plan.step ? "redirect the attack (or Step)" : "redirect the attack" }, note: [entry.plan.any ? `It sends the attack on from itself at another creature within the attack's reach or range (${besideNames}): ${attacker.name} rerolls the attack against that one.` : `It sends the attack at a creature beside it within the attack's reach (${besideNames}): ${attacker.name} rerolls the Strike's attack roll against that one.`, entry.plan.step ? "Or it Steps instead: move its token." : null].filter(Boolean).join(" ") });
}

// A melee hit on a creature whose effect hurts its attackers (batch 286, Conductive Shell: the module's self-effect with hitBack): that damage's card
// on the attacker. Not a reaction — no use spent.
async function hitBackAnswers(context, attacker) {
    if (!["success", "criticalSuccess"].includes(context.outcome) || (context.options ?? []).includes("item:ranged")) return;
    const target = context.target?.token ? fromUuidSync(context.target.token) : null;
    const hurting = target?.actor ? (target.actor.itemTypes?.effect ?? []).filter((effect) => effect.flags?.[MODULE_ID]?.hitBack?.formula) : [];
    for (const effect of hurting) {
        const hit = effect.flags[MODULE_ID].hitBack;
        await postCard({ plan: zoneDamagePlan(hit.name, [hit.formula]), item: { name: hit.name, uuid: effect.flags[MODULE_ID].strikeBuff?.uuid ?? null }, sourceActor: target.actor, sourceToken: target, tokens: [attacker], warning: `${attacker.name} hit ${target.name} in melee.` });
    }
}

// A critical hit on it (batch 100: Hellish Revenge, Spitting Rage), its breath recharged; its own hit (Flash of Brutality), made a critical one.
async function critAnswers(context, scene, combat, attacker) {
    const target = context.target?.token ? fromUuidSync(context.target.token) : null;
    const found = reactors(scene, combat);
    const hurt = context.outcome === "criticalSuccess" && target ? found.find((entry) => entry.token.id === target.id) : null;
    const revenge = hurt && isFoe(hurt.token, attacker) ? hurt.reactions.find(({ plan }) => plan.builtin === "crit-recharge") : null;
    if (revenge) await offer({ kind: "recharge", item: revenge.item, monster: hurt.token, actor: hurt.actor, target: attacker, trigger: "critically hit it", note: `${revenge.plan.recharges} recharges; it can use it at once, as part of this reaction: use it from its sheet.${revenge.plan.untilNatural ? ` Not again until ${revenge.plan.recharges} recharges on its own.` : ""}`, move: { label: `recharge ${revenge.plan.recharges}`, recharges: revenge.plan.recharges } });
    const own = context.outcome === "success" && target ? found.find((entry) => entry.token.id === attacker.id) : null;
    const flash = own && isFoe(own.token, target) ? own.reactions.find(({ plan, item }) => plan.builtin === "crit-upgrade" && !(Number(item.system?.frequency?.value) <= 0)) : null;
    if (flash) await offer({ kind: "upgrade", item: flash.item, monster: own.token, actor: own.actor, target, trigger: "was hit", note: "The hit becomes a critical hit: roll its critical damage from the attack card.", free: true });
}

// Its own Trip that succeeded (batch 137, Sweeping Hook: "successfully Trips a creature using an ogre hook"): its Strike at that creature.
async function trippedAnswer(context, scene, combat, tripper) {
    const target = context.target?.token ? fromUuidSync(context.target.token) : null;
    const mine = reactors(scene, combat).find((entry) => entry.token.id === tripper.id);
    if (!target || !mine || !isFoe(mine.token, target)) return;
    const entry = mine.reactions.find(({ plan }) => plan.builtin === "reaction-strike" && plan.triggers?.includes("tripped"));
    const strikes = entry ? meleeStrikes(mine.actor, `(${entry.plan.strike} only)`) : [];
    if (strikes.length) await offer({ kind: "strike", item: entry.item, monster: mine.token, actor: mine.actor, target, strikes, trigger: "was tripped by it", note: entry.plan.using ? `Only if the Trip was made with its ${entry.plan.using}.` : null });
}

// A creature a monster holds failing to Escape (batch 65: Savage, Gnashing Bite): the monster's Strike or card at it. The monster: the
// Escape's target, or else a foe in its reach.
async function escapeAnswers(message, context, scene, combat, escaper) {
    const holder = context.target?.token ? fromUuidSync(context.target.token) : null;
    const grid = gridOf(scene);
    // (Batch 137, Punish Flight: a Strike at a creature trying to Escape it, whatever the result.)
    for (const { token: monster, actor, reactions } of reactors(scene, combat)) {
        if (!isFoe(monster, escaper) || !sameLevel(monster, escaper) || (holder && holder.id !== monster.id)) continue;
        if (!holder && feetBetween(monster, escaper, grid) > provokeRadius(actor)) continue;
        const entry = reactions.find(({ plan }) => plan.builtin === "reaction-strike" && plan.triggers?.includes("escape"));
        const strikes = entry ? meleeStrikes(actor, `(${entry.plan.strike} only)`) : [];
        if (strikes.length) return offer({ kind: "strike", item: entry.item, monster, actor, target: escaper, strikes, trigger: "tried to Escape it", note: ["As it tries: if this Strike stops it, ignore the Escape's result.", entry.plan.noGrab ? "This Strike doesn't Grab on a hit (no Improved Grab)." : null].filter(Boolean).join(" "), noGrab: !!entry.plan.noGrab });
    }
    // (Batch 81: a reaction that makes the Escape harder, Tighten Coils: offered when its higher DC turns the success into a failure.)
    if (["success", "criticalSuccess"].includes(context.outcome)) {
        const dc = context.dc?.value;
        const roll = message.rolls?.[0];
        if (!Number.isFinite(dc)) return;
        for (const { token: monster, actor, reactions } of reactors(scene, combat)) {
            if (!isFoe(monster, escaper) || !sameLevel(monster, escaper) || (holder && holder.id !== monster.id)) continue;
            if (!holder && feetBetween(monster, escaper, grid) > provokeRadius(actor)) continue;
            const entry = reactions.find(({ plan }) => plan.builtin === "escape-guard");
            const change = entry ? higherAC({ total: roll?.total, dc, natural: roll?.dice?.[0]?.total ?? null, outcome: context.outcome }, entry.plan.value) : null;
            if (change) return offer({ kind: "ac", item: entry.item, monster, actor, target: escaper, trigger: `rolled ${degreeWords(change.before, true)} to Escape`, attack: { messageId: message.id, value: entry.plan.value, what: "Escape DC", ...change } });
        }
        // (Batch 122, Snagging Spines: a creature it held getting free, its Strike at it.)
        for (const { token: monster, actor, reactions } of reactors(scene, combat)) {
            if (!isFoe(monster, escaper) || !sameLevel(monster, escaper) || (holder && holder.id !== monster.id)) continue;
            if (!holder && feetBetween(monster, escaper, grid) > provokeRadius(actor)) continue;
            const entry = reactions.find(({ plan }) => plan.builtin === "reaction-strike" && plan.triggers?.includes("escaped"));
            const strikes = entry ? meleeStrikes(actor, `(${entry.plan.strike} only)`) : [];
            if (strikes.length) return offer({ kind: "strike", item: entry.item, monster, actor, target: escaper, strikes, trigger: "escaped its hold" });
            // (Batch 225, Serrated Teeth: its card, the damage on the creature getting free.)
            const card = reactions.find(({ plan }) => plan.trigger?.reaction && plan.trigger.event === "escaped");
            if (card) return offer({ kind: "card", item: card.item, monster, actor, target: escaper, trigger: "escaped its hold", free: !!card.plan.trigger.free });
        }
        return;
    }
    if (!["failure", "criticalFailure"].includes(context.outcome)) return;
    const critical = context.outcome === "criticalFailure";
    for (const { token: monster, actor, reactions } of reactors(scene, combat)) {
        if (!isFoe(monster, escaper) || !sameLevel(monster, escaper) || (holder && holder.id !== monster.id)) continue;
        if (!holder && feetBetween(monster, escaper, grid) > provokeRadius(actor)) continue;
        const why = `${critical ? "critically failed" : "failed"} to Escape`;
        for (const { item, plan } of reactions) {
            if (plan.builtin === "reaction-strike" && (plan.triggers?.includes("escape-failed") || (critical && plan.triggers?.includes("escape-critical-failure")))) {
                const strikes = meleeStrikes(actor, `(${plan.strike} only)`);
                if (strikes.length) return offer({ kind: "strike", item, monster, actor, target: escaper, strikes, trigger: why });
            }
            // (Recheck 43, Hundred Deadly Feet: a creature this one holds — Grabbed or Restrained, not by another known holder; a hold of unknown
            // source, the GM is asked.)
            if (!(plan.trigger?.reaction && plan.trigger.event === "escape-failed" && (!plan.trigger.critical || critical))) continue;
            const hold = holdState(monster, escaper);
            if (hold === "no" || hold === "other") continue;
            return offer({ ...(hold === "unknown" ? { confirm: `Is ${escaper.name} held by ${monster.name}?` } : {}), kind: "card", item, monster, actor, target: escaper, trigger: why, free: !!plan.trigger.free });
        }
    }
}

// Its reach, or the feet its trigger names.
function provokeRadius(actor, within) {
    if (typeof within === "number") return within;
    return Math.max(5, ...meleeStrikes(actor, "").map((strike) => strike.reach));
}

// A reaction with results of its own to a creature acting within its distance (Quick Spike, Brine Spit, Baleful Gaze; batch 22).
async function provokeTrigger(scene, combat, token, kind, words, { tradition = null } = {}) {
    const grid = gridOf(scene);
    for (const { token: monster, actor, reactions } of reactors(scene, combat)) {
        if (!isFoe(monster, token) || !sameLevel(monster, token)) continue;
        const entry = reactions.find(({ plan }) => plan.trigger?.reaction && plan.trigger.event === "provoke" && plan.trigger.triggers.includes(kind) && (!plan.trigger.tradition || !tradition || plan.trigger.tradition === tradition) && feetBetween(monster, token, grid) <= provokeRadius(actor, plan.trigger.within));
        // (Trigger family, Perverse Prayer: what the cast doesn't show — its tradition when unknown, a verbal component — asked of the GM first.)
        const ask = entry ? [entry.plan.trigger.tradition && !tradition ? `Was it a ${entry.plan.trigger.tradition} spell?` : null, entry.plan.trigger.verbal ? "Did it have a verbal component?" : null].filter(Boolean).join(" ") : "";
        if (entry) await offer({ kind: "card", item: entry.item, monster, actor, target: token, trigger: words, free: !!entry.plan.trigger.free, ...(ask ? { confirm: ask } : {}) });
    }
}

// Reactive Strike against a creature in reach that made a ranged attack or cast a manipulate spell.
async function reachTrigger(scene, combat, token, trigger, kind = null, { own = false } = {}) {
    const grid = gridOf(scene);
    for (const { token: monster, actor, reactions } of reactors(scene, combat)) {
        // (Not across the scene's levels — Astra, 2026-12-20.)
        if (!isFoe(monster, token) || !sameLevel(monster, token)) continue;
        // (Batch 64: a reaction Strike its trigger sets off on a ranged attack in its reach, Tail Smash's; the GM checks it was at it.)
        // (own, batch 225: only a reaction Strike that names the kind.)
        const entry = reactions.find(({ plan }) => (!own && plan.builtin === "reactive-strike") || (kind && plan.builtin === "reaction-strike" && plan.triggers?.includes(kind)));
        if (!entry) continue;
        const distance = feetBetween(monster, token, grid);
        // (Batch 68: a distance in feet, Snap Shot's, its Strike by name, ranged too.)
        // (Batch 242, Lurking Death: a teleport first — any melee Strike, from within its distance.)
        const strikes = (entry.plan.teleport ? meleeStrikes(actor, `(${entry.plan.strike} only)`).map((strike) => ({ ...strike, reach: entry.plan.within ?? strike.reach }))
            : entry.plan.within && entry.plan.builtin === "reaction-strike"
            ? (actor.system.actions ?? []).filter((action) => action.type === "strike" && action.label.toLowerCase().includes(entry.plan.strike)).map((action) => ({ slug: action.slug, label: action.label, reach: entry.plan.within }))
            : meleeStrikes(actor, entry.plan.builtin === "reaction-strike" ? `(${entry.plan.strike} only)` : entry.item.name)).filter((strike) => distance <= strike.reach);
        // (Batch 227: a save that keeps the action; the hit's conditions, a note.)
        const keeps = entry.plan.disruptSave ? ` unless the creature succeeds at a DC ${entry.plan.disruptSave.dc} ${entry.plan.disruptSave.statistic[0].toUpperCase()}${entry.plan.disruptSave.statistic.slice(1)} save` : "";
        const disrupts = own && entry.plan.disrupts ? (entry.plan.disrupts === "critical" ? "On a critical hit, the triggering action is disrupted." : `If the Strike hits, the triggering action is disrupted${keeps}.`) : null;
        if (strikes.length) await offer({ kind: "strike", item: entry.item, monster, actor, target: token, strikes, trigger, note: [entry.plan.criticalTrip ? CRITICAL_TRIP : null, entry.plan.note ?? null, disrupts].filter(Boolean).join(" ") || null });
    }
}

// A spell cast near it (batch 104: Spell Interception): its Strike offer at the caster, a hit disrupting the spell.
async function castInterception(scene, combat, caster) {
    const grid = gridOf(scene);
    for (const { token: monster, actor, reactions } of reactors(scene, combat)) {
        if (!isFoe(monster, caster) || !sameLevel(monster, caster)) continue;
        const entry = reactions.find(({ plan }) => plan.builtin === "reaction-strike" && plan.triggers?.includes("cast"));
        if (!entry) continue;
        const distance = feetBetween(monster, caster, grid);
        const strikes = meleeStrikes(actor, `(${entry.plan.strike} only)`).filter((strike) => distance <= Math.max(10, strike.reach));
        // (Batch 122, Thrusting Tail: at a penalty.)
        if (strikes.length) await offer({ kind: "strike", item: entry.item, monster, actor, target: caster, strikes, penalty: entry.plan.penalty ?? 0, trigger: "cast a spell near it", note: entry.plan.disrupts === "critical" ? "On a critical hit, the spell is disrupted." : entry.plan.disrupts ? "If the Strike hits, the spell is disrupted." : null });
    }
}

// An attack roll on a monster's ally (batch 66: Hammer Block, Stygian Guardian): the monster's +AC for it, offered when that changes the
// result; Reactive Defense's Strike after it, a note.
async function guardAlly(message, context, scene, combat, attacker) {
    const targetToken = context.target?.token ? fromUuidSync(context.target.token) : null;
    if (!targetToken || !inEncounter(combat).has(targetToken.id) || !["success", "criticalSuccess"].includes(context.outcome)) return;
    const roll = message.rolls?.[0];
    const dc = context.dc?.value;
    if (!Number.isFinite(dc)) return;
    const options = context.options ?? [];
    const ranged = options.includes("item:ranged") || (context.domains ?? []).includes("ranged-attack-roll");
    const grid = gridOf(scene);
    for (const { token: guard, actor, reactions } of reactors(scene, combat)) {
        if (guard.disposition !== targetToken.disposition || !isFoe(guard, attacker)) continue;
        // (Batch 182: a shield for itself too.)
        const entry = reactions.find(({ plan }) => plan.builtin === "ally-ac-reaction" && (!plan.ranged || ranged) && (guard.id !== targetToken.id || plan.self));
        if (!entry) continue;
        const within = entry.plan.within === "reach" ? provokeRadius(actor) : Number(entry.plan.within) || 5;
        if (guard.id !== targetToken.id && feetBetween(guard, targetToken, grid) > within) continue;
        const change = higherAC({ total: roll?.total, dc, natural: roll?.dice?.[0]?.total ?? null, outcome: context.outcome }, entry.plan.value);
        if (!change) continue;
        return offer({ kind: "ac", item: entry.item, monster: guard, actor, target: attacker, trigger: `rolled ${degreeWords(change.before)} against ${targetToken.name}`, note: [entry.plan.strike ? "Then its melee Strike at the attacker: roll it from its sheet." : null, entry.plan.note ?? null].filter(Boolean).join(" ") || null, attack: { messageId: message.id, value: entry.plan.value, ...change } });
    }
}

// (Batch 193, Ray Displacement: a spell attack at a monster that hit, its reaction rerolling it keeping the worse; a ranged spell's only.)
async function spellAttackAnswers(message, context, scene, combat, attacker) {
    const targetToken = context.target?.token ? fromUuidSync(context.target.token) : null;
    if (!targetToken || !inEncounter(combat).has(targetToken.id)) return;
    const mine = reactors(scene, combat).find((entry) => entry.token.id === targetToken.id);
    if (!mine || !isFoe(mine.token, attacker)) return;
    // (A ranged one: PF2e's "item:ranged" option.)
    const ranged = (context.options ?? []).includes("item:ranged");
    const entry = mine.reactions.find(({ plan }) => plan.builtin === "attack-misfortune" && plan.spell && (!plan.ranged || ranged));
    if (entry) await offer({ kind: "misfortune", item: entry.item, monster: mine.token, actor: mine.actor, target: attacker, trigger: `rolled ${degreeWords(context.outcome)} with a spell attack against it`, attack: { messageId: message.id } });
}

// (Batch 195, Siphon Life: a foe's healing spell within its distance — the GM applies the healing at its least (each die at 1, flat values
// halved); Use gives it its temporary Hit Points.)
async function healSiphonAnswers(scene, combat, caster) {
    const grid = gridOf(scene);
    for (const { token, actor, reactions } of reactors(scene, combat)) {
        const entry = reactions.find(({ plan }) => plan.builtin === "heal-siphon");
        if (!entry || token.id === caster.id || !isFoe(token, caster) || feetBetween(token, caster, grid) > (entry.plan.within ?? 60)) continue;
        // (Batch 209: a share of it instead — the creature gets that share, the monster the rest as temporary Hit Points for a minute.)
        // (Batch 220, Parasitic Healing: the creature gets half, and the monster regains the full amount.)
        const note = entry.plan.selfHeal === "full" ? `The creature regains only half, and ${token.name} regains the full amount. Apply that by hand.`
            : entry.plan.share ? `The healing is split: the creature gets ${entry.plan.share === 0.5 ? "half" : `${Math.round(entry.plan.share * 100)}%`}, and ${token.name} gets the rest as temporary Hit Points (gone after 1 minute). Apply that by hand.`
            : `Its healing is at its least: each die rolls 1 and flat values are halved. Apply it that way.${entry.plan.tempHp ? ` ${token.name} then gains ${entry.plan.tempHp} temporary Hit Points for ${entry.plan.tempRounds ?? 1} round.` : ""}`;
        await offer({ kind: "siphon", item: entry.item, monster: token, actor, target: caster, trigger: "cast a healing spell near it", note });
        return;
    }
}

// The rank of the spell a message is about: its origin's cast rank, its roll options' "item:rank:N", or the spell's own.
async function spellRankOf(message) {
    const origin = message.flags?.pf2e?.origin ?? message.flags?.pf2e?.context?.origin ?? null;
    const option = (message.flags?.pf2e?.context?.options ?? []).map((entry) => /^item:rank:(\d+)$/.exec(entry)?.[1]).find(Boolean);
    const rank = Number(origin?.castRank ?? option ?? (origin?.uuid ? (await fromUuid(origin.uuid))?.rank : NaN));
    return Number.isFinite(rank) && rank > 0 ? rank : null;
}

// (Trigger family, Redirect Magic) A foe's spell it saved against or that missed it: its card at the caster, with the spell's rank and damage type.
async function redirectAnswer(message, context, scene, combat, token) {
    const options = context.options ?? [];
    const origin = message.flags?.pf2e?.origin ?? context.origin ?? {};
    if (!(options.includes("item:type:spell") || origin.type === "spell" || message.item?.type === "spell")) return;
    const saved = context.type === "saving-throw" && ["success", "criticalSuccess"].includes(context.outcome);
    const missed = context.type !== "saving-throw" && ["failure", "criticalFailure"].includes(context.outcome);
    if (!saved && !missed) return;
    const defender = saved ? token : context.target?.token ? fromUuidSync(context.target.token) : null;
    // (Recheck 79: the caster's own token where the roll names it; its actor's token only when that actor has exactly one here.)
    // (Recheck 80: the recorded caster — never the saver's own actor; a named token only on this scene and of that actor, else nothing.)
    const casterActor = origin.actor ?? context.origin?.actor ?? (missed ? message.actor?.uuid : null) ?? null;
    const named = origin.token ?? context.origin?.token ?? null;
    const namedToken = named ? fromUuidSync(named) ?? null : null;
    const fits = namedToken && (namedToken.parent?.id ?? namedToken.scene?.id) === scene.id && (!casterActor || namedToken.actor?.uuid === casterActor);
    const sameActor = casterActor ? [...scene.tokens].filter((entry) => entry.actor?.uuid === casterActor) : [];
    const caster = missed ? token : named ? (fits ? namedToken : null) : sameActor.length === 1 ? sameActor[0] : null;
    if (!defender || !caster || defender.id === caster.id) return;
    // (Recheck 81: a missed attack whose recorded caster isn't its roller's actor — not offered.)
    if (missed && casterActor && caster.actor?.uuid !== casterActor) return;
    const mine = reactors(scene, combat).find((entry) => entry.token.id === defender.id);
    if (!mine || !isFoe(mine.token, caster)) return;
    const entry = mine.reactions.find(({ plan }) => plan.trigger?.reaction && plan.trigger.event === "redirect-spell");
    if (!entry) return;
    // (Recheck 79: the cast rank first; then the spell itself — its origin's, or the message's own item.)
    // (Recheck 80: the spell looked up once, a failed lookup falling back to the message's own item; the cast rank, then the roll's rank option,
    // then that spell's rank.)
    let looked = null;
    try { looked = origin.uuid ? await fromUuid(origin.uuid) : null; } catch { looked = null; }
    const spell = looked ?? (message.item?.type === "spell" ? message.item : null);
    const optionRank = options.map((entry) => /^item:rank:(\d+)$/.exec(entry)?.[1]).find(Boolean);
    const rank = [origin.castRank, optionRank, spell?.rank].map(Number).find((value) => Number.isInteger(value) && value >= 1) ?? null;
    const damageType = Object.values(spell?.system?.damage ?? {}).map((part) => part?.type).find(Boolean) ?? null;
    const name = spell?.name ?? message.item?.name ?? "a spell";
    const key = origin.messageId ? `cast:${origin.messageId}` : `roll:${message.id}`;
    // (Recheck 79: that casting or roll already offered — open, used or declined — isn't offered again.)
    if ((game.messages?.contents ?? []).some((other) => { const offered = other.flags?.[MODULE_ID]?.[FLAG]; return offered?.kind === "card" && offered.context?.key === key && offered.monster?.tokenUuid === mine.token.uuid; })) return;
    await offer({ kind: "card", item: entry.item, monster: mine.token, actor: mine.actor, target: caster, trigger: saved ? `cast ${name}; it saved` : `missed it with ${name}`, context: { rank, damageType, key, casterActor: caster.actor?.uuid ?? null }, encounter: combat });
}

// An attack roll on a monster: Nimble Dodge when its AC bonus changes the result; Challenge Fate on a hit.
async function defend(message, context, scene, combat, attacker) {
    const targetToken = context.target?.token ? fromUuidSync(context.target.token) : null;
    if (!targetToken || !inEncounter(combat).has(targetToken.id)) return;
    const mine = reactors(scene, combat).find((entry) => entry.token.id === targetToken.id);
    // (Trigger family, Scorching Gaze: a weapon attack on one of its allies — a monster within its distance of the attacker, not the target, that
    // answers attacks on its allies too; not an unarmed or spell attack.)
    const attackOptions = context.options ?? [];
    if (!attackOptions.includes("item:category:unarmed") && !attackOptions.includes("item:trait:unarmed") && context.type !== "spell-attack-roll" && !attackOptions.includes("item:type:spell")) {
        for (const guard of reactors(scene, combat)) {
            // (Recheck 54: PF2e's alliance first — an actor with no alliance (neutral) is never an ally; without it, a matching friendly or hostile
            // disposition; whether the target is seen is no part of it.)
            const guardActor = guard.actor, targetActor = targetToken.actor;
            const allied = typeof guardActor?.isAllyOf === "function" && targetActor && "alliance" in targetActor
                ? targetActor.alliance != null && guardActor.isAllyOf(targetActor)
                : guard.token.disposition === targetToken.disposition && ![0, globalThis.CONST?.TOKEN_DISPOSITIONS?.SECRET ?? -2].includes(targetToken.disposition);
            if (guard.token.id === targetToken.id || !isFoe(guard.token, attacker) || !allied) continue;
            // (Follow-up audit C4, Retaliate: "a creature within the thorn guardian's reach" — within: "reach", its longest melee reach.)
            const entry = guard.reactions.find(({ plan }) => plan.trigger?.reaction && plan.trigger.event === "attacked" && plan.trigger.allies && !(plan.trigger.within && feetBetween(guard.token, attacker, gridOf(scene)) > withinFeet(guard.actor, plan.trigger.within)));
            if (entry) await offer({ kind: "card", item: entry.item, monster: guard.token, actor: guard.actor, target: attacker, trigger: `attacked ${targetToken.name}`, ...(entry.plan.trigger.confirm ? { confirm: entry.plan.trigger.confirm } : {}), ...(entry.plan.trigger.release ? { release: true } : {}), note: "It comes before the attack roll: if its result stops the attack, set the roll aside." });
        }
    }
    if (!mine || !isFoe(mine.token, attacker)) return;
    const roll = message.rolls?.[0];
    const dc = context.dc?.value;
    const hit = ["success", "criticalSuccess"].includes(context.outcome);
    const options = context.options ?? [];
    const ranged = options.includes("item:ranged") || (context.domains ?? []).includes("ranged-attack-roll");
    const unarmed = options.includes("item:category:unarmed") || options.includes("item:trait:unarmed");
    const grid = gridOf(scene);
    const distance = feetBetween(mine.token, attacker, grid);
    // (Batch 248: a spell attack — PF2e 8.5 types it "attack-roll" with "item:type:spell".)
    const spellAttack = context.type === "spell-attack-roll" || options.includes("item:type:spell");
    const dealt = [...new Set(options.map((option) => /^item:damage:type:(\w+)$/.exec(option)?.[1]).filter(Boolean))];
    for (const { item, plan } of mine.reactions) {
        // Hypnotic Tattoos, Venom Spit: targeted by the attack (batch 18). PF2e has rolled it already: the GM sets it aside when
        // the reaction's result stops it.
        const trigger = plan.trigger;
        // (Astra's C4 review, Retaliate: a trigger for its ward alone isn't set off by an attack on itself.)
        if (trigger?.reaction && trigger.event === "attacked" && !trigger.allies && (!trigger.melee || !ranged) && !(trigger.within && distance > withinFeet(mine.actor, trigger.within))) {
            // (Position family, Tangling Kelp: "with a bludgeoning or slashing weapon" — not an unarmed attack; a weapon known to deal neither type
            // doesn't set it off; one of unknown type, the GM confirms.)
            let confirm = null;
            // (Recheck 43: nor a spell attack.)
            if (trigger.weapon && (unarmed || spellAttack)) continue;
            if (trigger.damageTypes?.length) {
                if (dealt.length && !dealt.some((type) => trigger.damageTypes.includes(type))) continue;
                if (!dealt.length) confirm = `Is ${attacker.name}'s weapon a ${trigger.damageTypes.join(" or ")} one?`;
            }
            if (trigger.confirm) confirm = [confirm, trigger.confirm].filter(Boolean).join(" ");
            return offer({ ...(confirm ? { confirm } : {}), ...(trigger.release ? { release: true } : {}), kind: "card", item, monster: mine.token, actor: mine.actor, target: attacker, trigger: "attacked it", free: !!trigger.free, note: "It comes before the attack roll: if its result stops the attack, set the roll aside." });
        }
        // Shrapnel Splash, Reactive Thrash: its card on Use.
        if (hitSetsOff(plan.trigger, { outcome: context.outcome, ranged, unarmed, distance })) {
            // (Recheck 58: a trigger that says Strike isn't set off by a spell attack.)
            if (plan.trigger.strike && spellAttack) continue;
            // (Recheck 9, Slime Squirt, Internal Furnace: damage of those types — a Strike known to deal none of them doesn't set it off; otherwise
            // the GM confirms the damage before the reaction is spent.)
            const wanted = (plan.trigger.damageTypes ?? []).flatMap((type) => (type === "physical" ? ["bludgeoning", "piercing", "slashing"] : [type]));
            if (wanted.length && dealt.length && !dealt.some((type) => wanted.includes(type))) continue;
            // (Recheck 10, Internal Furnace: "hits it with a physical attack" — the hit is known; only its kind may need asking, and a known physical one needs no question.)
            const physicalHit = plan.trigger.touchToo;
            const confirm = physicalHit ? (dealt.length ? null : `Was ${attacker.name}'s attack a physical one (bludgeoning, piercing or slashing)?`) : wanted.length ? `Did ${attacker.name}'s attack deal ${wanted.length > 1 ? `${wanted.slice(0, -1).join(", ")} or ${wanted.at(-1)}` : wanted[0]} damage to ${mine.token.name}?` : null;
            // (Astra's C4 review, Retributive Glare: its own question — did that creature damage it — kept.)
            const asked = [confirm, plan.trigger.confirm].filter(Boolean).join(" ") || null;
            return offer({ kind: "card", item, monster: mine.token, actor: mine.actor, target: attacker, trigger: `rolled ${degreeWords(context.outcome)} against it`, note: damageNote(plan.trigger), free: !!plan.trigger.free, confirm: asked });
        }
        // Only a hit it could undo (turning a miss into a critical miss rarely matters).
        // (Only melee or only ranged attacks when the trigger says so; what else it does, a note: "then Strides up to half its Speed".)
        // (Batch 248: a spell attack only, spellOnly.)
        // (Follow-up audit C4, Nauseating Glyphs: "hit by a weapon Strike" — not a spell attack, strikeOnly.)
        // (Astra's C4 review: nor an unarmed attack; and its glare comes whether or not the +2 changes the hit.)
        if (plan.builtin === "ac-reaction" && Number.isFinite(dc) && hit && (!plan.against || (plan.against === "ranged") === ranged) && (!plan.spellOnly || spellAttack) && !(plan.strikeOnly && (spellAttack || unarmed))) {
            const change = higherAC({ total: roll?.total, dc, natural: roll?.dice?.[0]?.total ?? null, outcome: context.outcome }, plan.value) ?? (plan.afterUse ? { before: context.outcome, after: context.outcome, unchanged: true } : null);
            if (change) return offer({ kind: "ac", item, monster: mine.token, actor: mine.actor, target: attacker, trigger: `rolled ${degreeWords(change.before)} against it`, note: plan.notes?.join(" ") || null, attack: { messageId: message.id, value: plan.value, ...change } });
        }
        if (plan.builtin === "attack-misfortune" && !plan.spell && hit) return offer({ kind: "misfortune", item, monster: mine.token, actor: mine.actor, target: attacker, trigger: `rolled ${degreeWords(context.outcome)} against it`, attack: { messageId: message.id } });
        // Wished Away (batch 29): resistance to all damage against the critical hit, for the GM as the damage is applied.
        if (plan.builtin === "crit-resistance" && context.outcome === "criticalSuccess") {
            const text = `Resistance ${plan.value} to all damage against this attack: take ${plan.value} off each damage type as you apply its damage.`;
            return offer({ kind: "flat", item, monster: mine.token, actor: mine.actor, target: attacker, trigger: "critically hit it", note: text, attack: { messageId: message.id, dc: null, text } });
        }
        // (No check, batch 29: Collapse, Twist Fate: the critical hit becomes a normal hit; Collapse leaves it immobilized and off-guard.)
        // (Batch 58, Unbidden Thoughts: the attacker chooses, a normal hit or the critical hit and Frightened 2; a button for each.)
        const or = plan.or ? `${plan.or.slug.replace(/^\w/, (letter) => letter.toUpperCase())} ${plan.or.value}` : null;
        if (plan.builtin === "crit-downgrade" && context.outcome === "criticalSuccess") return offer({ kind: "flat", item, monster: mine.token, actor: mine.actor, target: attacker, trigger: "critically hit it", note: or ? `${attacker.name} chooses: the critical hit becomes a normal hit, or it stands and ${attacker.name} is ${or}.` : plan.dc == null ? `The critical hit becomes a normal hit${plan.collapse ? "; it collapses, Immobilized and Off-Guard until it re-forms (an action)" : ""}.` : "On a success, the critical hit becomes a normal hit.", attack: { messageId: message.id, dc: plan.dc ?? null, free: item.system?.actionType?.value === "free", collapse: Boolean(plan.collapse), ...(plan.or ? { or: { ...plan.or, label: or } } : {}) } });
        // Concealment against the attack (Shadow Evade): offered on a hit, the attacker's flat check; a failure misses (2026-10-10).
        if (plan.builtin === "conceal-reaction" && hit && (!plan.ranged || ranged)) {
            return offer({ kind: "flat", item, monster: mine.token, actor: mine.actor, target: attacker, trigger: `rolled ${degreeWords(context.outcome)} against it`, note: `${attacker.name} rolls a DC ${plan.dc} flat check (${plan.dc === 11 ? "as if it were Hidden" : "concealment"}); on a failure, the attack misses.`,
                attack: { messageId: message.id, dc: plan.dc, success: "success. The attack still hits.", failure: "failure. The attack misses: ignore its damage and effects." } });
        }
    }
}

// Its own Strike that hits or critically hits (Pin Prey, Storm Smite, Go For the Eyes; batch 18): the Strike its trigger
// names, a creature no bigger than it says.
// (Batch 236, Swift Claw: its hits this turn by Strike and target — the second with the Strike it names sets it off.)
const turnHits = new Map();
async function ownStrike(message, context, scene, combat, token) {
    if (!["success", "criticalSuccess"].includes(context.outcome)) return;
    const mine = reactors(scene, combat).find((entry) => entry.token.id === token.id);
    if (!mine) return;
    const strike = message.flags?.pf2e?.origin?.uuid ? await fromUuid(message.flags.pf2e.origin.uuid) : null;
    const target = context.target?.token ? await fromUuid(context.target.token) : null;
    if (!strike || !target?.actor || !isFoe(mine.token, target)) return;
    const when = `${combat?.round ?? 0}:${combat?.turn ?? 0}`;
    const key = `${mine.token.id}|${target.id}|${String(strike.name ?? "").toLowerCase()}`;
    const seen = turnHits.get(key);
    const count = seen?.when === when ? seen.count + 1 : 1;
    turnHits.set(key, { when, count });
    const swift = count === 2 ? mine.reactions.find(({ plan }) => plan.builtin === "reaction-strike" && plan.triggers?.includes("two-hits") && String(strike.name ?? "").toLowerCase().includes(plan.after ?? "")) : null;
    const swiftStrikes = swift ? meleeStrikes(mine.actor, `(${swift.plan.strike} only)`) : [];
    if (swiftStrikes.length) await offer({ kind: "strike", item: swift.item, monster: mine.token, actor: mine.actor, target, strikes: swiftStrikes, trigger: `was hit twice by its ${strike.name}`, note: "No multiple attack penalty on this Strike, and it doesn't add to it: roll it as its first attack." });
    for (const { item, plan } of mine.reactions) {
        const trigger = plan.trigger;
        if (!trigger?.reaction || trigger.event !== "own-strike" || !trigger.on?.includes(context.outcome)) continue;
        // (Follow-up audit, Voltaic Surge: "Frequency once per minute" — PF2e's frequency; none left (or a use not recorded), no offer.
        // Live check 12-20, recheck 96: a timed use this module spent comes back once its time has passed — refillTimed.)
        await refillTimed(item);
        if (Number(item.system?.frequency?.value) <= 0 || unrecordedUse.has(item.uuid)) continue;
        const conditions = [...(target.actor.conditions ?? [])].map((condition) => condition.slug);
        if (!ownStrikeSetsOff(trigger, { outcome: context.outcome, strikeName: strike.name, options: context.options ?? [], conditions, ownTurn: combat?.combatant ? combat.combatant.tokenId === mine.token.id : null }) || !fitsSize(target.actor.size, trigger.maxSize)) continue;
        return offer({ kind: "card", item, monster: mine.token, actor: mine.actor, target, trigger: `took ${degreeWords(context.outcome)} from ${strike.name}`, free: !!trigger.free });
    }
}

// A creature ending its turn adjacent to a monster (Biting Snakes, batch 55): its Strike offer at that creature.
async function onTurnEnd(combat) {
    const token = combat.previous?.tokenId ? combat.scene?.tokens?.get(combat.previous.tokenId) ?? game.scenes.get(combat.previous.sceneId ?? "")?.tokens?.get(combat.previous.tokenId) : null;
    const scene = token?.parent;
    if (!token?.actor || !scene) return;
    const grid = gridOf(scene);
    // (Saves audit pilot, Bolster the Wounded: its own reaction as its turn ends — "and is not at maximum HP", when it says so.)
    const self = reactors(scene, combat).find((entry) => entry.token.id === token.id);
    const ownEnd = self?.reactions.find(({ plan }) => plan.trigger?.event === "own-turn-end");
    const hp = token.actor.system?.attributes?.hp;
    if (ownEnd && (!ownEnd.plan.trigger.wounded || Number(hp?.value) < Number(hp?.max))) await offer({ kind: "card", item: ownEnd.item, monster: token, actor: token.actor, target: null, trigger: "its turn ends" , encounter: combat });
    for (const { token: monster, actor, reactions } of reactors(scene, combat)) {
        if (monster.id === token.id || !isFoe(monster, token) || !sameLevel(monster, token)) continue;
        const entry = reactions.find(({ plan }) => plan.builtin === "reaction-strike" && plan.triggers?.includes("turn-end-adjacent"));
        if (!entry || feetBetween(monster, token, grid) > 5) continue;
        const strikes = meleeStrikes(actor, `(${entry.plan.strike} only)`);
        if (strikes.length) await offer({ kind: "strike", item: entry.item, monster, actor, target: token, strikes, penalty: entry.plan.penalty ?? 0, trigger: "ended its turn beside it" , encounter: combat });
    }
}

// A creature's turn starting within the distance of a monster's reaction to it (Petrifying Glance, Draining Glance).
async function onTurnStart(combat) {
    const token = combat.combatant?.token;
    const scene = token?.parent;
    if (!token?.actor || !scene) return;
    // (Batch 245, Whirling Hands: a creature starting its turn in a monster's reach — its Strike offer, a free action's or its reaction's.)
    const grid = gridOf(scene);
    for (const { token: monster, actor, reactions } of reactors(scene, combat)) {
        if (monster.id === token.id || !isFoe(monster, token) || !sameLevel(monster, token)) continue;
        const entry = reactions.find(({ plan }) => plan.builtin === "reaction-strike" && plan.triggers?.includes("turn-start-adjacent"));
        if (!entry) continue;
        const distance = feetBetween(monster, token, grid);
        const strikes = meleeStrikes(actor, `(${entry.plan.strike} only)`).filter((strike) => distance <= strike.reach);
        if (strikes.length) await offer({ kind: "strike", item: entry.item, monster, actor, target: token, strikes, penalty: entry.plan.penalty ?? 0, trigger: "started its turn in its reach", free: !!entry.plan.free , encounter: combat });
    }
    // Its own free action as its turn begins (Shrieking Frenzy, Sudden Surge; batch 26).
    const self = reactors(scene, combat).find((entry) => entry.token.id === token.id);
    const own = self?.reactions.find(({ plan }) => plan.trigger?.event === "own-turn-start");
    if (own) await offer({ kind: "card", item: own.item, monster: token, actor: token.actor, target: null, trigger: "its turn begins", free: true, ownTurn: true , encounter: combat });
    const living = !["undead", "construct"].some((trait) => token.actor.traits?.has?.(trait));
    for (const { token: monster, actor, reactions } of reactors(scene, combat)) {
        if (!isFoe(monster, token) || !sameLevel(monster, token)) continue;
        const entry = reactions.find(({ plan }) => plan.trigger?.reaction && plan.trigger.event === "turn-start" && (!plan.trigger.living || living));
        if (!entry || feetBetween(monster, token, grid) > entry.plan.trigger.within) continue;
        await offer({ kind: "card", item: entry.item, monster, actor, target: token, trigger: `starts its turn within ${entry.plan.trigger.within} feet`, free: !!entry.plan.trigger.free , encounter: combat });
    }
}

// A condition landing on a monster that negates it (Shake It Off, Slough Skin; batch 49, the user's choice): the offer to remove it,
// while it has a use left (its frequency). Not for a condition that helps it, nor off-guard.
const NOT_HARMFUL = new Set(["off-guard", "quickened", "concealed", "hidden", "invisible", "undetected", "unnoticed"]);
async function onConditionGained(item) {
    const slug = item.slug ?? item.system?.slug;
    if (!slug || NOT_HARMFUL.has(slug)) return;
    const token = item.actor?.token ?? item.actor?.getActiveTokens?.(false, true)?.[0] ?? null;
    const scene = token?.parent;
    if (!scene) return;
    if (slug === "prone") await mishapAnswers(scene, token, "fell prone");
    // (Recheck 77: the affected token's own encounter, whichever one is in view.)
    const combat = encounterOf(token) ?? runningCombat(scene);
    const mine = reactors(scene, combat).find((entry) => entry.token.id === token.id);
    // (Batch 289, Quick Escape: a card offered as it gains the condition — its Escape as it's grabbed.)
    const gained = mine?.reactions.find(({ plan }) => plan.trigger?.reaction && plan.trigger.event === "condition-gained" && (plan.trigger.slugs ?? []).includes(slug));
    if (gained) await offer({ kind: "card", item: gained.item, monster: token, actor: mine.actor, target: null, trigger: `became ${item.name}`, note: gained.plan.notes?.join(" ") || null , encounter: combat });
    const entry = mine?.reactions.find(({ plan }) => plan.builtin === "negate-condition" && (!plan.conditions || plan.conditions.includes(slug)));
    if (!entry) return;
    await refillTimed(entry.item);
    const left = Number(entry.item.system?.frequency?.value);
    if ((Number.isFinite(left) && left <= 0) || unrecordedUse.has(entry.item.uuid)) return;
    // (Batch 226, Fearless Rush: the condition 1 lower, then a Stride toward an enemy — the GM's move.)
    const reduceBy = Number(entry.plan.reduceBy) || 0;
    await offer({ kind: "negate", item: entry.item, monster: token, actor: mine.actor, target: null, trigger: `it would be ${item.name}`, negate: { itemId: item.id, name: item.name, ...(reduceBy ? { reduceBy, slug } : {}), ...(Number(entry.plan.flat) > 0 ? { flat: Number(entry.plan.flat) } : {}) }, note: entry.plan.stride ? "Then it Strides toward an enemy: move its token." : null , encounter: combat });
}

// A failed save in an encounter (batch 53): the saver's own Cat's Luck (that kind of save; a reroll keeping the better, while it has a use
// today) or Golden Luck (one degree better), or an ally's Word of Wisdom within its distance (one degree better, for the GM to apply).
async function saveAnswers(message, context, scene, combat, saver) {
    const statistic = ["fortitude", "reflex", "will"].find((save) => context.statistic === save || (context.domains ?? []).includes(save));
    const better = context.outcome === "criticalFailure" ? "a failure" : "a success";
    const grid = gridOf(scene);
    // (Batch 107: the effect's traits, for an ally's reroll or bonus against a mental, emotion or illusion effect.)
    const effectTraits = new Set([...(context.options ?? []).map((option) => /^(?:origin:)?item:trait:([\w-]+)$/.exec(option)?.[1]).filter(Boolean), ...(context.traits ?? []).map((trait) => trait?.name ?? trait)]);
    // (Batch 273: what the save was against — its item, for a reaction to a foe's failed save against the monster's own ability or spell.)
    const originUuid = message.flags?.pf2e?.origin?.uuid ?? context.origin?.uuid ?? null;
    const origin = originUuid ? fromUuidSync(originUuid) : null;
    const originActor = origin?.actor?.uuid ?? message.flags?.pf2e?.origin?.actor ?? context.origin?.actor ?? null;
    for (const { token, actor, reactions } of reactors(scene, combat)) {
        const self = token.id === saver.id;
        for (const { item, plan } of reactions) {
            // (Batch 273: Mass Improved Grab, Siphon Faith — a foe's failed save against its own ability (by name), spell or effect of a trait: its card at
            // that creature.)
            if (plan.trigger?.reaction && plan.trigger.event === "foe-failed-save" && isFoe(token, saver)) {
                const its = originActor && originActor === actor.uuid;
                const named = !plan.trigger.ability || String(origin?.name ?? "").toLowerCase() === plan.trigger.ability.toLowerCase();
                const spellOk = !plan.trigger.spell || origin?.type === "spell" || message.flags?.pf2e?.origin?.type === "spell";
                const traitOk = !plan.trigger.traits?.length || plan.trigger.traits.some((trait) => effectTraits.has(trait));
                const near = !plan.trigger.within || feetBetween(token, saver, grid) <= plan.trigger.within;
                // (Batch 300, Instant Suggestion: a Will save only.)
                const saveOk = !plan.trigger.save || statistic === plan.trigger.save;
                if ((plan.trigger.anyone || its) && named && spellOk && traitOk && near && saveOk) {
                    await offer({ kind: "card", item, monster: token, actor, target: saver, trigger: `failed a save against ${origin?.name ?? "its effect"}`, free: !!plan.trigger.free });
                    break;
                }
                continue;
            }
            // (Batch 107: Hold Fast, Distracting Frolic, Guide to Fortune — an ally's failed save rerolled, keeping the better; Stay Strong!,
            // Free Mind — a bonus to it, offered when it turns the failure around.)
            if (plan.ally && ["save-reroll", "save-bonus-reaction"].includes(plan.builtin) && (!self || plan.self)) {
                if (!self && (token.disposition !== saver.disposition || (plan.within && feetBetween(token, saver, grid) > plan.within))) continue;
                if ((plan.save && plan.save !== statistic) || (plan.against && ![plan.against].flat().some((trait) => effectTraits.has(trait))) || (plan.animal && !saver.actor?.traits?.has?.("animal"))) continue;
                if (plan.builtin === "save-reroll") await refillTimed(item);
                const left = Number(item.system?.frequency?.value);
                if (plan.uses && Number.isFinite(left) && left <= 0) continue;
                if (plan.builtin === "save-reroll" && unrecordedUse.has(item.uuid)) continue;
                // (Each helper's own offer; the GM picks.)
                if (plan.builtin === "save-reroll") {
                    // (Batch 181: the new result kept, a critical failure on it a failure — the GM's to apply.)
                    await offer({ kind: "reroll", item, monster: token, actor, target: self ? null : saver, trigger: `failed ${self ? "its" : "a"} ${statistic ?? ""} save`.replace(/ {2,}/g, " "), attack: { messageId: message.id, keep: plan.keep ?? "higher" }, note: plan.floor ? "If the reroll is a critical failure, it's a failure instead." : null });
                    break;
                }
                const roll = message.rolls?.[0];
                const dc = context.dc?.value;
                if (!Number.isFinite(dc) || !Number.isFinite(roll?.total)) continue;
                const after = degreeOf(roll.total + plan.value, dc, roll.dice?.[0]?.total ?? null);
                if (after === context.outcome) continue;
                await offer({ kind: "ac", item, monster: token, actor, target: saver, trigger: `failed a ${statistic ?? ""} save`.replace(/ {2,}/g, " "), note: plan.upgrade ? "If the save becomes a success, it's a critical success instead." : null, attack: { messageId: message.id, value: plan.value, what: "to the save", before: context.outcome, after } });
                break;
            }
            // (Batch 168, Drowning Drone: its skill check, the higher of it and the save resolving the effect — its own save, or an ally's
            // within its distance (of its trait, where it names one); that kind of save, against the effect's traits it names.)
            if (plan.builtin === "save-skill" && (self || plan.ally)) {
                if (!self && (token.disposition !== saver.disposition || feetBetween(token, saver, grid) > plan.within || (plan.allyTrait && !saver.actor?.traits?.has?.(plan.allyTrait)))) continue;
                if ((plan.save && plan.save !== statistic) || (plan.against && !plan.against.some((trait) => effectTraits.has(trait)))) continue;
                const roll = message.rolls?.[0];
                const dc = context.dc?.value;
                if (!Number.isFinite(dc) || !Number.isFinite(roll?.total)) continue;
                const skill = plan.skill.replace(/^\w/, (letter) => letter.toUpperCase());
                // (Gadget Defense: what the save doesn't show — the effect deals Hit Point damage — asked first.)
                await offer({ ...(plan.confirm ? { confirm: plan.confirm } : {}), kind: "save-skill", item, monster: token, actor, target: self ? null : saver, trigger: `failed ${self ? "its" : "a"} ${statistic ?? ""} save (DC ${dc}${message.item?.name ? `, against ${message.item.name}` : ""})`.replace(/ {2,}/g, " "), skill: { slug: plan.skill }, attack: { messageId: message.id, total: roll.total, dc, before: context.outcome, ...(Number.isFinite(message.timestamp) ? { at: new Date(message.timestamp).toLocaleTimeString() } : {}), ...(plan.instead ? { instead: true } : {}) }, note: plan.ally ? `One ${skill} check counts for it and its ${plan.allyTrait ? `${plan.allyTrait} ` : ""}allies in the area against that effect.` : null });
                break;
            }
            // (Batch 65: "must use the new result", keep "new"; a free action's.)
            if (self && !plan.ally && plan.builtin === "save-reroll" && (!plan.save || plan.save === statistic)) {
                // (Batch 217: only against a spell where it says so.)
                const fromSpell = message.flags?.pf2e?.origin?.type === "spell" || (context.options ?? []).some((option) => /^origin:item:type:spell$|^item:type:spell$/.test(option));
                if (plan.against === "spell" && !fromSpell) continue;
                // (Batch 266, All This Will Happen Again: only against an effect with that trait.)
                if (plan.against && plan.against !== "spell" && !effectTraits.has(plan.against)) continue;
                await refillTimed(item);
                const left = Number(item.system?.frequency?.value);
                if ((Number.isFinite(left) && left <= 0) || unrecordedUse.has(item.uuid)) continue;
                return offer({ kind: "reroll", item, monster: token, actor, target: null, trigger: `failed its ${statistic ?? ""} save`.replace(/ {2,}/g, " "), attack: { messageId: message.id, keep: plan.keep ?? "higher" }, free: !!plan.free, note: [plan.mythic ? "It costs a Mythic Point." : null, ...(plan.notes ?? [])].filter(Boolean).join(" ") || null });
            }
            // (Batch 87, Occult Ward: a bonus to its own save, offered when it turns the failure around; against a spell, a spell's save.)
            if (self && !plan.ally && plan.builtin === "save-bonus-reaction") {
                const roll = message.rolls?.[0];
                const dc = context.dc?.value;
                const spell = message.flags?.pf2e?.origin?.type === "spell" || (context.options ?? []).some((option) => /^origin:item:type:spell$|^item:type:spell$/.test(option));
                const magical = spell || (context.options ?? []).some((option) => /^(?:origin:)?item:trait:(?:magical|arcane|divine|occult|primal)$/.test(option));
                // (Batch 214, Scatter: its Reflex save only; against an area, the GM's — a note.)
                if (!Number.isFinite(dc) || !Number.isFinite(roll?.total) || (plan.against === "spell" && !spell) || (plan.against === "magical" && !magical) || (plan.kind && plan.kind !== statistic) || (plan.against && !["spell", "magical"].includes(plan.against) && !effectTraits.has(plan.against))) continue;
                const after = degreeOf(roll.total + plan.value, dc, roll.dice?.[0]?.total ?? null);
                if (after === context.outcome) continue;
                return offer({ kind: "ac", item, monster: token, actor, target: null, trigger: `failed its ${statistic ?? ""} save`.replace(/ {2,}/g, " "), attack: { messageId: message.id, value: plan.value, what: "to the save", before: context.outcome, after }, note: plan.area ? "Only against an area effect (and +" + plan.value + " AC against a splash attack aimed at it)." : (plan.notes?.length ? plan.notes.join(" ") : null) });
            }
            if (plan.builtin !== "save-boost" || (self ? plan.ally : !plan.ally)) continue;
            if (!self && (token.disposition !== saver.disposition || (plan.within && feetBetween(token, saver, grid) > plan.within))) continue;
            // (Batch 65: only a critical failure, Reality Twist's; once a day, Stubborn Resolve's.)
            if (plan.criticalOnly && context.outcome !== "criticalFailure") continue;
            // (Batch 133, Gardener's Resolve: only a failure, of its Will save, against a mental or fear effect; its damage on itself.)
            if ((plan.failureOnly && context.outcome !== "failure") || (plan.save && plan.save !== statistic) || (plan.against?.length && !plan.against.some((trait) => effectTraits.has(trait)))) continue;
            if (plan.selfDamage) return offer({ kind: "boost", item, monster: token, actor, target: null, trigger: "failed a saving throw", note: [`The save becomes ${plan.toSuccess ? "a success" : better}: apply that result instead.`, `It takes ${plan.selfDamage.replace(/\[(\w+)\]/, " $1")} damage: roll and apply it.`, ...(plan.notes ?? [])].join(" "), free: !!plan.free });
            const left = Number(item.system?.frequency?.value);
            if (self && plan.uses && Number.isFinite(left) && left <= 0) continue;
            // (Batch 169, Flash of Insight: a success, whatever it rolled — "Use it: a success".)
            return offer({ kind: "boost", item, monster: token, actor, target: self ? null : saver, trigger: self ? "failed a saving throw" : "failed a saving throw", note: [`The save becomes ${plan.toCritical ? "a critical success" : plan.toSuccess ? "a success" : better}: apply that result instead.${plan.recharge ? ` Not again for ${plan.recharge} rounds.` : ""}`, ...(plan.notes ?? [])].join(" "), free: !!plan.free, ...(plan.toSuccess ? { attack: { label: "a success" } } : {}) });
        }
    }
}

// A creature a monster downed (You're Next, batch 52): that monster's reaction offer, its card at the GM's target. The monster: the
// source of the damage the core remembered for the creature, in the last ten seconds.
async function onDowned(actor) {
    const source = game.modules.get("pf2e-resolution-core")?.api?.patches?.damage?.lastSource(actor.uuid);
    if (!source?.actor || Date.now() - (source.at ?? 0) > 10000) return;
    for (const token of actor.getActiveTokens(false, true)) {
        const scene = token.parent;
        const combat = scene && runningCombat(scene);
        if (!combat) continue;
        const mine = reactors(scene, combat).find((entry) => entry.actor.uuid === source.actor);
        const entry = mine?.reactions.find(({ plan }) => plan.trigger?.reaction && plan.trigger.event === "downs");
        // (Batch 140, Absorb Sin: which creature counts, a note.)
        if (entry) await offer({ kind: "card", item: entry.item, monster: mine.token, actor: mine.actor, target: null, trigger: `downed ${token.name}`, free: !!entry.plan.trigger.free, note: entry.plan.trigger.note ?? null });
        // (Batch 105, Deadly Cleave: another Strike with that weapon at a different creature, at the same multiple attack penalty.)
        const cleave = mine?.reactions.find(({ plan }) => plan.builtin === "reaction-strike" && plan.triggers?.includes("downs"));
        const strikes = cleave ? meleeStrikes(mine.actor, `(${cleave.plan.strike} only)`) : [];
        if (strikes.length) await offer({ kind: "strike", item: cleave.item, monster: mine.token, actor: mine.actor, target: null, strikes, trigger: `downed ${token.name}`, note: `Only if its ${cleave.plan.strike} Strike downed it. At a different creature (target it first), at the same multiple attack penalty as that Strike; it counts toward the penalty.` });
    }
}

// A foe's mishap within a monster's distance (Jeer at Failure, batch 57: "A foe within 90 feet becomes Prone or critically fails on a
// Strike"): the monster's reaction, at that foe.
// (Batch 252: targetId — the token the critically failed Strike was at, for a trigger on the monster itself only, onSelf.)
async function mishapAnswers(scene, token, why, targetId = null) {
    const combat = runningCombat(scene);
    if (!combat || !inEncounter(combat).has(token.id)) return;
    const grid = gridOf(scene);
    for (const { token: monster, actor, reactions } of reactors(scene, combat)) {
        if (!isFoe(monster, token) || !sameLevel(monster, token)) continue;
        const entry = reactions.find(({ plan }) => plan.trigger?.reaction && plan.trigger.event === "foe-mishap" && (!plan.trigger.onSelf || targetId === monster.id));
        if (!entry || (entry.plan.trigger.within && feetBetween(monster, token, grid) > withinFeet(actor, entry.plan.trigger.within))) continue;
        // (Follow-up audit C4, Counter-Charge: what the module can't see — a Stride within reach first, a melee weapon — the GM confirms.)
        await offer({ kind: "card", item: entry.item, monster, actor, target: token, trigger: why, free: !!entry.plan.trigger.free, ...(entry.plan.trigger.confirm ? { confirm: entry.plan.trigger.confirm } : {}) });
    }
}

// A creature losing a condition within a monster's distance (Consume Fear, batch 46): the monster's reaction, on itself.
async function onConditionLost(item) {
    const slug = item.slug ?? item.system?.slug;
    const token = item.actor?.token ?? item.actor?.getActiveTokens?.(false, true)?.[0] ?? null;
    const scene = token?.parent;
    if (!slug || !scene) return;
    const grid = gridOf(scene);
    // (Batch 227, Tail Sweep: Prone ending on the creature's own turn is its Stand — the reaction Strikes that name it.)
    // (Recheck 77: the creature's own encounter.)
    const combat = encounterOf(token) ?? runningCombat(scene);
    if (slug === "prone" && combat?.started && combat.combatant?.tokenId === token.id) await reachTrigger(scene, combat, token, "stood up", "stand", { own: true });
    for (const { token: monster, actor, reactions } of reactors(scene, combat)) {
        if (monster.id === token.id) continue;
        const entry = reactions.find(({ plan }) => plan.trigger?.reaction && plan.trigger.event === "condition-lost" && plan.trigger.condition === slug);
        if (!entry || (entry.plan.trigger.within && feetBetween(monster, token, grid) > entry.plan.trigger.within)) continue;
        await offer({ kind: "card", item: entry.item, monster, actor, target: null, trigger: `${token.name} is no longer ${slug}`, free: !!entry.plan.trigger.free , encounter: combat });
    }
}

// The encounter starting: a monster's reaction to rolling initiative (Chilling Cry, Predestined Defeat).
async function onInitiative(combat) {
    const scene = combat.scene ?? game.scenes.get(combat.combatants.contents[0]?.sceneId);
    if (!scene) return;
    for (const { token: monster, actor, reactions } of reactors(scene, combat)) {
        const entry = reactions.find(({ plan }) => plan.trigger?.reaction && plan.trigger.event === "initiative");
        // (Batch 139, Daunting Charisma: only with the skills it names.)
        const skills = entry?.plan.trigger.skills?.map((skill) => skill[0].toUpperCase() + skill.slice(1));
        if (entry) await offer({ kind: "card", item: entry.item, monster, actor, target: null, trigger: "rolls initiative", free: !!entry.plan.trigger.free, note: skills?.length ? `Only if it rolled initiative with ${skills.join(" or ")}.` : null });
    }
    // (Batch 170, Guide's Warning, Warning Hoot: its allies' initiative higher. They've rolled by the time the encounter starts, so the bonus
    // goes on their totals; Vare's is written as a passive.)
    const taking = inEncounter(combat);
    for (const monster of scene.tokens) {
        const actor = monster.actor;
        if (!actor || actor.type !== "npc" || monster.hidden || !taking.has(monster.id) || actor.isDead) continue;
        const item = (actor.itemTypes?.action ?? []).find((entry) => compile(entry)?.builtin === "initiative-warning");
        const plan = item ? compile(item) : null;
        if (!plan || (!plan.free && reactionUsed(actor, item.name))) continue;
        const skills = plan.skills.map((skill) => skill[0].toUpperCase() + skill.slice(1));
        await offer({ kind: "initiative", item, monster, actor, target: null, trigger: "rolls initiative", free: !!plan.free, attack: { value: plan.value, ...(plan.within ? { within: plan.within } : {}), ...(plan.self ? { self: true } : {}) }, note: [plan.self ? "Its own initiative roll." : `Only if it rolled initiative with ${skills.join(" or ")}, and for the allies ${plan.within ? `within ${plan.within} feet` : "that can hear or see it"}.`, ...(plan.notes ?? [])].join(" ") });
    }
    // (Batch 199, Uncanny Pounce: a Stride and its Strike as it rolls initiative, free; the skill it names in its note.)
    for (const monster of scene.tokens) {
        const actor = monster.actor;
        if (!actor || actor.type !== "npc" || monster.hidden || !taking.has(monster.id) || actor.isDead) continue;
        const item = (actor.itemTypes?.action ?? []).find((entry) => compile(entry)?.builtin === "strike-activity" && compile(entry)?.initiative);
        const plan = item ? compile(item) : null;
        const strikes = plan ? meleeStrikes(actor, `(${plan.strike} only)`) : [];
        if (strikes.length) await offer({ kind: "strike", item, monster, actor, target: null, strikes, trigger: "rolls initiative", free: true, note: plan.notes?.join(" ") || null });
    }
}

// A creature reduced to 0 HP near a monster whose reaction answers it (2026-10-13, batch 300: Consume Soul's "A living creature within 30 feet of the
// ravener dies", Soul Feast's adjacent one): its card at that creature.
async function onNearbyDeath(actor) {
    const living = !["undead", "construct"].some((trait) => actor.traits?.has?.(trait));
    for (const token of actor.getActiveTokens(false, true)) {
        const scene = token.parent;
        const combat = scene && runningCombat(scene);
        if (!combat) continue;
        const grid = gridOf(scene);
        for (const { token: monster, actor: monsterActor, reactions } of reactors(scene, combat)) {
            if (monster.id === token.id) continue;
            const entry = reactions.find(({ plan }) => plan.trigger?.reaction && plan.trigger.event === "nearby-death" && (!plan.trigger.living || living));
            if (!entry || feetBetween(monster, token, grid) > (entry.plan.trigger.within ?? 30)) continue;
            await offer({ kind: "card", item: entry.item, monster, actor: monsterActor, target: token, trigger: "fell nearby", free: !!entry.plan.trigger.free, note: entry.plan.trigger.dies ? "Only if it dies, not just falls unconscious." : null, triggerTarget: true });
        }
    }
}

// Reduced to 0 HP: Ferocity, or Death Frenzy's last Strike.
async function onDown(actor) {
    if (actor.type !== "npc") return;
    for (const token of actor.getActiveTokens(false, true)) {
        const scene = token.parent;
        const combat = scene && runningCombat(scene);
        if (!combat) continue;
        // (Batch 106: You Don't Have My Permission to Die!, Soul Anchor, Recall the Fallen — an ally within its distance keeps it up.)
        const grid = gridOf(scene);
        for (const { token: friend, actor: friendActor, reactions } of reactors(scene, combat)) {
            if (friend.id === token.id || friend.disposition !== token.disposition) continue;
            const entry = reactions.find(({ plan }) => plan.builtin === "rescue");
            const left = Number(entry?.item.system?.frequency?.value);
            if (!entry || (entry.plan.perDay && Number.isFinite(left) && left <= 0) || feetBetween(friend, token, grid) > (entry.plan.sees ? Infinity : entry.plan.within ?? 30)) continue;
            if (entry.plan.living && ["undead", "construct"].some((trait) => actor.traits?.has?.(trait))) continue;
            // (Batch 195, Reawaken!: as it dies — back at half its Hit Points, or at 0 HP Dying 1 at the start of its next turn, or stable at 0 HP;
            // a creature once, for the GM to keep to.)
            const max = Number(actor.system?.attributes?.hp?.max) || 1;
            if (entry.plan.onDeath) {
                const back = entry.plan.hp === "half" ? `It returns to life at half its Hit Points (${Math.max(1, Math.floor(max / 2))}).` : entry.plan.dying ? `It returns to life at 0 HP, Dying ${entry.plan.dying}, at the start of its next turn.` : "It returns to life stable at 0 HP.";
                await offer({ kind: "rescue", item: entry.item, monster: friend, actor: friendActor, target: token, trigger: "died", note: `${back} Only a willing creature, and each creature only once.`, survive: { hp: entry.plan.hp === "half" ? Math.max(1, Math.floor(max / 2)) : 0, dying: entry.plan.dying ?? 0, stable: !!entry.plan.stable, back: true, wounded: false, doomed: 0, perDay: false } });
                continue;
            }
            const note = [entry.plan.heal ? `It regains ${entry.plan.heal} Hit Points.` : "It stays at 1 HP.", entry.plan.doomed ? `It becomes Doomed ${entry.plan.doomed}${entry.plan.fastHealing ? ` and gains fast healing equal to ${friend.name}'s level for 1 minute` : ""}.` : null, entry.plan.oncePerTarget ? "Not again on this creature for 24 hours." : null].filter(Boolean).join(" ");
            await offer({ kind: "rescue", item: entry.item, monster: friend, actor: friendActor, target: token, trigger: "is reduced to 0 HP", note, survive: { hp: entry.plan.heal ?? 1, wounded: false, doomed: entry.plan.doomed ?? 0, perDay: !!entry.plan.perDay } });
        }
        const mine = reactors(scene, combat, { atZero: true }).find((entry) => entry.token.id === token.id);
        if (!mine) continue;
        for (const { item, plan } of mine.reactions) {
            // (Batch 67, Ferocity's kin: its Hit Points, whether it's wounded, a use of its frequency, a Mythic Point, a Strike after.)
            const left = Number(item.system?.frequency?.value);
            if (plan.builtin === "ferocity" && (plan.wounded === false || (actor.getCondition?.("wounded")?.value ?? 0) < 3) && !(plan.uses && Number.isFinite(left) && left <= 0)) {
                const hp = plan.hp ?? 1;
                await offer({ kind: "ferocity", item, monster: token, actor, target: null, trigger: "is reduced to 0 HP", free: !!plan.free, note: [plan.mythic ? "It costs a Mythic Point." : null, plan.strike ? `Then its ${plan.strike} Strike at a creature in its reach: roll it from its sheet.` : null, plan.note ?? null].filter(Boolean).join(" ") || null, survive: { hp, wounded: plan.wounded !== false } });
            }
            // (Batch 297: creatures it summons as it falls — Final Spite's horn, the cobbled bruiser's swarm.)
            if (plan.builtin === "conjure" && plan.trigger?.event === "death") await offer({ kind: "card", item, monster: token, actor, target: null, trigger: "is reduced to 0 HP", note: (plan.notes ?? []).join(" ") || null });
            if (plan.builtin === "death-strike") {
                const strikes = meleeStrikes(actor, plan.strike ? `(${plan.strike} only)` : item.name);
                if (strikes.length) await offer({ kind: "strike", item, monster: token, actor, target: null, strikes, trigger: "is reduced to 0 HP: a Strike before it dies", note: "It Strikes your target." });
            }
        }
    }
}

// Damage on a monster's ally: Retributive Strike, against the creature whose turn it is when that's a foe.
// The damage just applied, by type (batch 71): the latest damage roll's instances (within 15 seconds), [{ type, total }]; null when
// there's no damage roll to go by.
// (Recheck 51: the damage roll it was — only one aimed at this creature, not yet matched to earlier damage, whose total is the damage taken:
// sure, and spent so a later hit can't reuse it. Two such rolls, or one whose total isn't what it took (resistance, weakness, or another
// hit): not sure — its source asked of the GM, its types never used to hold an offer back. With no token, the latest roll, as before.)
const matchedRolls = new Set();
function lastDamageTypes(token = null, taken = null) {
    const recent = game.messages.contents.slice(-10).reverse().filter((entry) => entry.flags?.pf2e?.context?.type === "damage-roll" && Date.now() - (entry.timestamp ?? 0) < 15000);
    const listOf = (message) => {
        const instances = message?.rolls?.[0]?.instances ?? [];
        return instances.length ? instances.map((instance) => ({ type: instance.type, total: Number(instance.total) || 0 })) : null;
    };
    const uuid = token?.document?.uuid ?? token?.uuid ?? null;
    if (!uuid) return listOf(recent[0]);
    const total = (entry) => (entry.rolls?.[0]?.instances ?? []).reduce((sum, instance) => sum + (Number(instance.total) || 0), 0);
    const aimed = recent.filter((entry) => entry.flags.pf2e.context.target?.token === uuid && !matchedRolls.has(entry.id ?? entry));
    const exact = aimed.filter((entry) => Number.isFinite(taken) && total(entry) === taken);
    const pick = exact.length === 1 ? exact[0] : !exact.length && aimed.length === 1 ? aimed[0] : null;
    const sure = exact.length === 1;
    if (sure) matchedRolls.add(pick.id ?? pick);
    const list = pick ? listOf(pick) : null;
    const candidates = [...new Set((pick ? [pick] : exact.length ? exact : aimed).map((entry) => entry.speaker?.token).filter(Boolean))];
    // (Recheck 53: each candidate's damage types, for a reaction that needs one once the GM picks the roller.)
    // (Recheck 54: every candidate roll of that roller, not one of them.)
    const typesBy = {};
    for (const entry of (exact.length ? exact : aimed).filter((entry) => entry.speaker?.token)) (typesBy[entry.speaker.token] ??= []).push((listOf(entry) ?? []).map(({ type }) => type));
    return { list, sure: sure && !!list, source: pick?.speaker?.token ?? null, candidates, typesBy };
}

async function onDamaged(actor, amount, { tempHit = false } = {}) {
    for (const token of actor.getActiveTokens(false, true)) {
        const scene = token.parent;
        const combat = scene && runningCombat(scene);
        if (!combat || !inEncounter(combat).has(token.id)) continue;
        const attacker = combat.combatant?.token;
        // (Trigger family, Blood Accusation: this damage from its own persistent bleed — PF2e's roll for it, spoken by this creature within the
        // last 15 seconds — offers a monster within its distance (a foe of it) its Demoralize at it; the crit's damage, the GM's.)
        // (Recheck 53: that roll's bleed is the damage taken — otherwise (resisted, or another hit) the GM confirms it was the bleed.)
        const bleedRoll = game.messages.contents.slice(-10).reverse().find((entry) => Date.now() - (entry.timestamp ?? 0) < 15000 && (entry.speaker?.token === token.id || (!entry.speaker?.token && entry.speaker?.actor === actor.id)) && (entry.rolls?.[0]?.instances ?? []).some((instance) => instance.persistent && instance.type === "bleed"));
        const bleedTotal = (bleedRoll?.rolls?.[0]?.instances ?? []).filter((instance) => instance.persistent && instance.type === "bleed").reduce((sum, instance) => sum + (Number(instance.total) || 0), 0);
        const bled = !!bleedRoll;
        // (Recheck 55: PF2e's persistent rolls name no target and applying one isn't tied to its roll, so which damage was the bleed is never
        // proven — the GM always confirms before anything's spent.)
        const bleedAsk = bled ? `Was this ${amount} damage ${token.name}'s persistent bleed (its bleed roll was ${bleedTotal})?` : null;
        if (bled) for (const near of reactors(scene, combat)) {
            if (near.token.id === token.id || !isFoe(near.token, token)) continue;
            const accuse = near.reactions.find(({ plan }) => plan.builtin === "reaction-strike" && plan.skill && plan.triggers?.includes("bleeding") && feetBetween(near.token, token, gridOf(scene)) <= (Number(plan.within) || 30));
            if (accuse) await offer({ kind: "skill", item: accuse.item, monster: near.token, actor: near.actor, target: token, trigger: `took persistent bleed damage`, ...(bleedAsk ? { confirm: bleedAsk } : {}), skill: { slug: accuse.plan.skill, shift: (accuse.plan.bonus ?? 0) - (accuse.plan.penalty ?? 0) }, note: accuse.plan.note ?? null });
        }
        // Its own reaction to damage on it (Solar Flare, Caustic Blood): the creature whose turn it is taken as the attacker.
        const mine = reactors(scene, combat).find((entry) => entry.token.id === token.id);
        // (Batch 132: not when the damage roll's types are known and none is one it names — Electric Reflexes on slashing damage.)
        // (Recheck 50: the roll aimed at this creature, for an answer that sends the damage back — its source and its part of a type.)
        const aimed = lastDamageTypes(token, amount);
        const typeFits = (wanted) => !wanted?.length || !aimed.sure || aimed.list.some(({ type }) => wanted.includes(type) || (wanted.includes("physical") && ["bludgeoning", "piercing", "slashing"].includes(type)));
        // (Batch 297: "takes 25 or more … damage" — that much at once; the amount kept, for a summon it heightens.)
        const own = mine?.reactions.find(({ plan }) => plan.trigger?.reaction && plan.trigger.event === "damaged" && typeFits(plan.trigger.damageTypes) && !(Number(plan.trigger.min) > amount));
        // (Recheck 51: who it answers — the source of the roll that was this damage; one roll that may be it, that roll's source, the GM
        // confirming; several, the GM picks; none, the creature whose turn it is (confirmed, for one that sends the damage back).)
        const tokenOf = (id) => (id ? scene.tokens.get?.(id) ?? [...scene.tokens].find((entry) => entry.id === id) ?? null : null);
        // (Recheck 52: a matching roll whose speaker isn't on the scene (none, or deleted) doesn't say who dealt it — not sure.)
        if (aimed.sure && !tokenOf(aimed.source)) aimed.sure = false;
        const rollers = aimed.candidates.map(tokenOf).filter((entry) => entry && entry.id !== token.id);
        const answerer = aimed.sure ? tokenOf(aimed.source) ?? attacker : rollers.length === 1 ? rollers[0] : rollers.length > 1 ? null : attacker;
        if (own?.plan.builtin === "conjure") {
            await offer({ kind: "card", item: own.item, monster: token, actor, target: null, trigger: `It took ${amount} damage`, note: [damageNote(own.plan.trigger), ...(own.plan.notes ?? [])].filter(Boolean).join(" ") || null, context: { damage: amount } });
        } else if (own && !(Number(own.plan.trigger.within) > 0 && !(rollers.length > 1 ? rollers.some((entry) => isFoe(token, entry) && feetBetween(token, entry, gridOf(scene)) <= Number(own.plan.trigger.within)) : answerer && answerer.id !== token.id && isFoe(token, answerer) && feetBetween(token, answerer, gridOf(scene)) <= Number(own.plan.trigger.within)))) {
            // (Trigger family: "a creature within 30 feet … deals damage to it", "from a creature it can sense within 10 feet" — the creature whose turn it
            // is, that near; otherwise nothing offered.)
            const foe = answerer && answerer.id !== token.id && answerer.parent?.id === scene.id && isFoe(token, answerer) ? answerer : null;
            // (Batch 132, Electric Reflexes: at a creature beside it — the attacker only when it's adjacent.)
            const beside = own.plan.targeting?.target === "an adjacent creature";
            // (Recheck 50, Share Pain and Splatter: the one whose roll it was, where the roll aimed at it says; otherwise the creature whose turn it is,
            // the GM confirming it dealt the damage.)
            const echo = own.plan.fromTrigger;
            const near = foe && (!beside || feetBetween(token, foe, gridOf(scene)) <= 5) ? foe : null;
            // (Recheck 52: not sure of the roll — who dealt it, and the kind of damage it needs, asked of the GM before anything's spent.)
            const wantTypes = own.plan.trigger.damageTypes?.length && !aimed.sure ? ` Was it ${own.plan.trigger.damageTypes.join(" or ")} damage?` : "";
            const askWho = near && !aimed.sure ? `Did ${near.name} deal this damage to ${token.name}?${wantTypes}` : null;
            const chooseFrom = rollers.length > 1 ? rollers.filter((entry) => isFoe(token, entry) && !(Number(own.plan.trigger.within) > 0 && feetBetween(token, entry, gridOf(scene)) > Number(own.plan.trigger.within))).map((entry) => ({ tokenUuid: entry.uuid, name: entry.name, types: aimed.typesBy?.[entry.id] ?? null })) : null;
            await offer({ kind: "card", item: own.item, monster: token, actor, target: near, trigger: foe ? `hurt it (${amount} damage, ${aimed.sure ? `${foe.name}'s roll` : `on ${foe.name}'s turn`})` : `It took ${amount} damage`, note: [damageNote(own.plan.trigger), chooseFrom?.length ? `Rolls at it came from ${chooseFrom.map((entry) => entry.name).join(" and ")}: the GM picks which dealt this.` : null, beside && !near ? "At a creature beside it: target it first." : null].filter(Boolean).join(" ") || null, free: !!own.plan.trigger.free, ...(own.plan.trigger.confirm || askWho ? { confirm: [askWho, own.plan.trigger.confirm].filter(Boolean).join(" ") } : {}), ...(echo ? { context: { damage: amount, rolled: aimed.list ? [...aimed.list] : null }, triggerTarget: Boolean(near) } : {}), ...(chooseFrom?.length ? { chooseFrom } : {}) });
        }
        // (Batch 143: its own champion reaction to a foe within 15 feet hurting it — Selfish Shield's resistance as HP back; Iron Command's choice
        // and Destructive Vengeance's damage both ways for the GM.)
        const vow = mine?.reactions.find(({ plan }) => plan.builtin === "champion-reaction" && plan.self);
        const near = attacker && attacker.id !== token.id && attacker.parent?.id === scene.id && isFoe(token, attacker) && feetBetween(token, attacker, gridOf(scene)) <= 15 ? attacker : null;
        if (vow && near) {
            const plan = vow.plan;
            const extra = plan.note ? ` ${plan.note}` : "";
            if (plan.slug === "selfish-shield") await offer({ kind: "resist", item: vow.item, monster: token, actor, target: near, trigger: `damaged it (${amount})`, note: `Resistance ${plan.resistance} against this damage.${extra}`, retribution: { ally: { actorUuid: actor.uuid, name: token.name }, restore: Math.min(amount, plan.resistance) } });
            else if (plan.slug === "iron-command") await offer({ kind: "move", item: vow.item, monster: token, actor, target: near, trigger: `damaged it (${amount})`, note: `${near.name} chooses: kneel (drop Prone), or refuse and take ${plan.dice}d6 mental damage.${extra}`, move: { label: "command it to kneel" } });
            else if (plan.slug === "destructive-vengeance") await offer({ kind: "move", item: vow.item, monster: token, actor, target: near, trigger: `damaged it (${amount})`, note: `It takes ${plan.selfDamage} more damage, and deals ${plan.damage.replace(/\[(\w+)\]$/, " $1")} damage to ${near.name}.${extra}`, move: { label: "take more, deal it back" } });
        }
        // (Recheck 97, Putrid Evanescence: damage by another creature — asked only when the module can't tell who dealt it; its invisibility noted.)
        // Skittish (batch 98): damage from a Strike, the creature whose turn it is taken as the attacker; the GM checks it was a Strike.
        // (Batch 136, Crumble: any foe's damage, and where it must be, for the GM.)
        const off = mine?.reactions.find(({ plan }) => plan.builtin === "withdraw" && plan.on === "damaged");
        if (off) {
            // (Recheck 98, Putrid Evanescence: "damaged by another creature" — the source of the roll matched to this damage, of any side; its own
            // damage, no offer; not known, the GM confirms another creature dealt it, nobody named.)
            const matched = off.plan.byCreature && aimed.sure ? tokenOf(aimed.source) : null;
            // (Recheck 99: a matched source that isn't a creature — a hazard, a vehicle — doesn't set it off.)
            // (Recheck 100: named only when it's positively a creature; one whose actor or type can't be read goes to the GM's unnamed question.)
            const notCreature = (entry) => typeof entry?.actor?.isOfType === "function" && !entry.actor.isOfType("creature");
            const isCreature = (entry) => typeof entry?.actor?.isOfType === "function" && entry.actor.isOfType("creature");
            const ownDamage = off.plan.byCreature && (matched?.id === token.id || notCreature(matched));
            const foe = off.plan.byCreature ? (isCreature(matched) ? matched : null) : attacker && attacker.id !== token.id && attacker.parent?.id === scene.id && isFoe(token, attacker) ? attacker : null;
            const move = withdrawMove(off.plan);
            // (Recheck 99: not known who dealt it — the GM's Yes before anything is spent.)
            const askAnother = off.plan.byCreature && !foe ? { confirm: `Did another creature deal this ${amount} damage to ${token.name}?` } : {};
            if (!ownDamage) await offer({ ...askAnother, kind: "move", item: off.item, monster: token, actor, target: foe, trigger: foe ? `damaged it (${amount})` : `It took ${amount} damage`, note: [off.plan.byCreature ? (foe ? null : "Only if another creature dealt the damage.") : off.plan.hostile ? `Only damage from a hostile source${off.plan.while ? `, while ${off.plan.while}` : ""}.` : `Only if the damage came from a${off.plan.melee ? " melee" : ""} Strike.`, move.note, ...(off.plan.byCreature ? off.plan.notes ?? [] : [])].filter(Boolean).join(" "), move: { label: move.label } });
        }
        // Liquefy, Chipping Scales (batch 71): its resistance against that damage, given back as Hit Points (the GM checks the type);
        // an enemy's damage only when it says so; while it has a use left.
        // (The damage's types from its damage roll when there is one: no offer when none of them sets it off; the resistance off each type.)
        // (Not while its resistance from before still lasts: they don't stack.)
        const resist = mine?.reactions.find(({ plan }) => plan.builtin === "resist-damage" && !plan.spell);
        const usesLeft = Number(resist?.item.system?.frequency?.value);
        const lasting = resist && actor.itemTypes.effect.some((effect) => effect.flags?.[MODULE_ID]?.resist && effect.name === resist.item.name && !effect.isExpired);
        if (resist && !lasting && !(Number.isFinite(usesLeft) && usesLeft <= 0)) {
            const plan = resist.plan;
            // (Recheck 52: the roll matched above, its roller the source; not sure, the creature whose turn it is, the GM asked.)
            const from = aimed.sure ? tokenOf(aimed.source) : answerer;
            const foe = from && from.id !== token.id && from.parent?.id === scene.id && isFoe(token, from) ? from : null;
            const kinds = aimed.sure ? aimed.list : null;
            const fits = (type, types) => !types || types.includes(type) || (types.includes("physical") && ["bludgeoning", "piercing", "slashing"].includes(type));
            if ((!plan.foe || foe) && (!kinds || kinds.some(({ type }) => fits(type, plan.on)))) {
                // (Batch 213: Shadow Siphon's half of the damage; Runic Resistance's one type of it — the type it took most of.)
                const half = plan.value === "half";
                const triggering = plan.types?.includes("triggering");
                const main = kinds ? kinds.filter(({ type }) => fits(type, plan.on)).reduce((best, kind) => (!best || kind.total > best.total ? kind : best), null) : null;
                const restore = half ? Math.floor(amount / 2) : triggering ? Math.min(amount, main ? Math.min(plan.value, main.total) : plan.value) : Math.min(amount, kinds ? kinds.filter(({ type }) => fits(type, plan.types)).reduce((sum, { total }) => sum + Math.min(plan.value, total), 0) : plan.value);
                const note = [half ? `Half this damage${plan.magical ? ", only from a spell or magical effect" : ""}.` : null, triggering ? `Resistance ${plan.value} to ${main ? main.type : "one damage type of it (its choice)"}.` : null, kinds || half || triggering ? null : `Only against ${plan.on ? `${plan.on.join(" or ")} damage` : "damage"}${plan.attack ? " from an attack" : ""}${plan.foe ? " by an enemy" : ""}: resistance ${plan.value}${plan.types ? ` to ${plan.types.join(", ")}` : ""}, so fewer Hit Points back if part of it was another type.`, kinds && plan.attack ? "Only against an attack's damage." : null, plan.lasts ? (plan.lasts === 1 ? "It keeps the resistance until the end of its next turn." : `It keeps the resistance for ${plan.lasts} rounds, or until it uses this again.`) : null, plan.acPenalty ? `Its AC is ${plan.acPenalty} lower for a day.` : null, plan.shift ? "It then teleports to an adjacent space: move its token." : null, plan.quickened ? `It also becomes Quickened for ${plan.quickened} rounds.` : null, plan.melee ? "Only a melee attack from a creature beside it." : null, plan.note ?? null].filter(Boolean).join(" ");
                // (Recheck 52: what it would have kept off is known only from a sure roll, with no resistance or weakness of its own to those types and
                // no temporary Hit Points lost; otherwise the GM enters it, no more than it lost nor the resistance.)
                const defenses = actor.system?.attributes ?? {};
                const touched = (kinds ?? []).map(({ type }) => type);
                const shaped = [...(defenses.resistances ?? []), ...(defenses.weaknesses ?? [])].some((entry) => ["all-damage", ...touched].includes(entry?.type) || (entry?.type === "physical" && touched.some((type) => ["bludgeoning", "piercing", "slashing"].includes(type))));
                const ask = !half && (!kinds || shaped || tempHit) ? { max: Math.min(amount, Number(plan.value) || amount) } : null;
                const confirm = !aimed.sure && (plan.foe || foe) ? `Did ${foe?.name ?? "a foe"} deal this damage to ${token.name}?` : null;
                await offer({ kind: "resist", item: resist.item, monster: token, actor, target: foe, trigger: foe ? `damaged it (${amount})` : `It took ${amount} damage`, note: note || null, ...(confirm ? { confirm } : {}), retribution: { ally: { actorUuid: actor.uuid, name: token.name }, restore: ask ? 0 : restore, ...(ask ? { ask } : {}), ...(triggering && main ? { type: main.type } : {}) } });
            }
        }
        // Furious Flailing, Splinter (batch 61): damage of its types (the GM checks the type), its Strike at a random creature in its
        // reach (the GM's target), or at the attacker beside it; the trolls' flat check against persistent fire, a note.
        const flail = mine?.reactions.find(({ plan }) => plan.builtin === "reaction-strike" && plan.triggers?.includes("damaged-by"));
        if (flail) {
            const near = attacker && attacker.id !== token.id && attacker.parent?.id === scene.id && isFoe(token, attacker) && feetBetween(token, attacker, gridOf(scene)) <= 5;
            const foe = !flail.plan.random && near ? attacker : null;
            const strikes = (actor.system.actions ?? []).filter((action) => action.type === "strike" && action.label.toLowerCase().includes(flail.plan.strike)).map((action) => ({ slug: action.slug, label: action.label }));
            const note = [flail.plan.damageTypes?.length ? `Only if it was ${flail.plan.damageTypes.join(" or ")} damage.` : null, flail.plan.random ? `At a random ${flail.plan.ranged ? "enemy within its first range increment" : "creature within its reach"}: target it first.` : foe ? null : "At a creature beside it: target it first.", flail.plan.persistentFire || flail.plan.persistentType ? `If it has persistent ${flail.plan.persistentType ?? "fire"} damage, it also attempts a DC 15 flat check to remove it.` : null].filter(Boolean).join(" ");
            if (strikes.length) await offer({ kind: "strike", item: flail.item, monster: token, actor, target: foe, strikes, trigger: foe ? `damaged it (${amount})` : `It took ${amount} damage`, note });
        }
        if (!attacker || attacker.id === token.id || attacker.parent?.id !== scene.id) continue;
        const grid = gridOf(scene);
        // Wing Thrash (batch 54): an adjacent enemy (the one whose turn it is) that damages it, a Strike back (and one at another);
        // Squealed Outrage (batch 57): the Strike back only.
        const thrash = mine?.reactions.find(({ plan }) => plan.builtin === "reaction-strike" && plan.triggers?.includes("damaged-adjacent"));
        // (Batch 103: within its Strike's reach, Retaliatory Strike's tail.)
        const thrashFrom = thrash ? feetBetween(token, attacker, grid) : Infinity;
        if (thrash && isFoe(token, attacker) && thrashFrom <= Math.max(5, ...meleeStrikes(actor, `(${thrash.plan.strike} only)`).map((strike) => strike.reach))) {
            const strikes = meleeStrikes(actor, `(${thrash.plan.strike} only)`).filter((strike) => thrashFrom <= Math.max(5, strike.reach));
            // (Batch 103, Retaliatory Strike: its extra dice on a hit.)
            // (Batch 122: Reactive Gnaw's damage type; Vengeful Sting's +2 damage.)
            if (strikes.length) await offer({ kind: "strike", item: thrash.item, monster: token, actor, target: attacker, strikes, penalty: thrash.plan.penalty ?? 0, trigger: `damaged it (${amount})`, note: [thrash.plan.damageTypes?.length ? `Only if it was ${thrash.plan.damageTypes.join(" or ")} damage.` : null, thrash.plan.second ? "It can make a second Strike at another adjacent creature." : null, thrash.plan.extraDamage ? `If the Strike hits, add ${thrash.plan.extraDamage} damage.` : null, thrash.plan.damageBonus ? `If the Strike hits, add ${thrash.plan.damageBonus} to its damage.` : null].filter(Boolean).join(" ") || null });
        }
        // Vengeful Throw (batch 103): damage from a creature at least that far away, a ranged Strike back.
        const throwBack = mine?.reactions.find(({ plan }) => plan.builtin === "reaction-strike" && plan.triggers?.includes("damaged-far"));
        if (throwBack && isFoe(token, attacker) && feetBetween(token, attacker, grid) >= (throwBack.plan.from ?? 20)) {
            const strikes = (actor.system.actions ?? []).filter((action) => action.type === "strike" && action.item?.isRanged && action.label.toLowerCase().includes(throwBack.plan.strike ?? "")).map((action) => ({ slug: action.slug, label: action.label }));
            if (strikes.length) await offer({ kind: "strike", item: throwBack.item, monster: token, actor, target: attacker, strikes, trigger: `damaged it (${amount}) from afar`, note: "Only if the damage came from that creature." });
        }
        // Avenging Claws (batch 103): an enemy within its distance that damages its ally, a Step toward it and a Strike.
        for (const { token: monster, actor: monsterActor, reactions } of reactors(scene, combat)) {
            if (monster.id === token.id || monster.disposition !== token.disposition || !isFoe(monster, attacker) || !sameLevel(monster, attacker)) continue;
            const entry = reactions.find(({ plan }) => plan.builtin === "reaction-strike" && plan.triggers?.includes("ally-damaged"));
            if (!entry || feetBetween(monster, attacker, grid) > (entry.plan.within ?? 5)) continue;
            const strikes = meleeStrikes(monsterActor, `(${entry.plan.strike} only)`);
            if (strikes.length) await offer({ kind: "strike", item: entry.item, monster, actor: monsterActor, target: attacker, strikes, trigger: `damaged ${token.name} (${amount})`, note: `Only if it was a melee attack.${entry.plan.step ? " It Steps toward the attacker first: move its token." : ""}` });
        }
        for (const { token: monster, actor: monsterActor, reactions } of reactors(scene, combat)) {
            if (monster.id === token.id || monster.disposition !== token.disposition || !isFoe(monster, attacker) || !sameLevel(monster, attacker)) continue;
            // (Batch 106: Human Shield, Mortal Shield, Interposition — its ward's damage taken in its place, all of it or half.)
            const guard = reactions.find(({ plan }) => plan.builtin === "intercept");
            if (guard && feetBetween(monster, token, grid) <= (guard.plan.within ?? 5)) {
                const taken = guard.plan.share >= 1 ? amount : Math.floor(amount / 2);
                const ward = { boss: "its boss", master: "its master", liege: "its liege", ward: "its ward" }[guard.plan.ward] ?? null;
                await offer({ kind: "intercept", item: guard.item, monster, actor: monsterActor, target: attacker, trigger: `damaged ${token.name} (${amount})`, note: [ward ? `Only if ${token.name} is ${ward}.` : null, guard.plan.strikes ? "Only a Strike's damage." : guard.plan.attacks ? "Only a Strike's or a spell attack's damage." : null, guard.plan.swap ? "It Strides beside the ally and they switch places: move both tokens." : null, guard.plan.note ?? null].filter(Boolean).join(" ") || null, retribution: { ally: { actorUuid: actor.uuid, name: token.name }, restore: taken, taken, unreduced: !!guard.plan.unreduced } });
            }
            // (Batch 143: Glimpse of Redemption, Liberating Step — the ally's resistance, and what the foe chooses or the ally gets, for the GM.)
            const other = reactions.find(({ plan }) => plan.builtin === "champion-reaction" && !plan.self);
            if (other && feetBetween(monster, token, grid) <= 15 && feetBetween(monster, attacker, grid) <= 15) {
                const resistance = other.plan.resistance ?? 0;
                const restore = Math.min(amount, resistance);
                const told = other.plan.slug === "glimpse-of-redemption"
                    ? `${attacker.name} chooses: ${token.name} takes none of it (give back all ${amount}), or ${token.name} resists ${restore} and ${attacker.name} is Enfeebled 2 until the end of its next turn.`
                    : `${token.name} resists ${restore} of it (resistance ${resistance}), then can attempt to Escape or a new save against a grab, restraint, immobilization or paralysis as a free action, and Step.`;
                await offer({ kind: "retribution", item: other.item, monster, actor: monsterActor, target: attacker, strikes: [], trigger: `damaged ${token.name} (${amount})`, note: told, retribution: { ally: { actorUuid: actor.uuid, name: token.name }, restore } });
                continue;
            }
            const entry = reactions.find(({ plan }) => plan.builtin === "retributive-strike");
            if (!entry) continue;
            const distance = (other) => feetBetween(monster, other, grid);
            if (distance(token) > 15 || distance(attacker) > 15) continue;
            const strikes = meleeStrikes(monsterActor, entry.item.name).filter((strike) => distance(attacker) <= strike.reach);
            const resistance = entry.plan.resistance ?? 0;
            const restore = Math.min(amount, resistance);
            await offer({
                kind: "retribution", item: entry.item, monster, actor: monsterActor, target: attacker, strikes,
                trigger: `damaged ${token.name} (${amount})`,
                note: `${token.name} resists ${restore} of it (resistance ${resistance}).${strikes.length ? "" : ` ${attacker.name} isn't in reach for a Strike.`}`,
                retribution: { ally: { actorUuid: actor.uuid, name: token.name }, restore }
            });
        }
    }
}

// A trap's own Strike (2026-10-13, batch 299): offered at each creature the GM targets (for "one adjacent creature", those beside it when none
// is), free — the trap's reaction is set off once, at all of them; it joins the turns when it "then rolls initiative".
export async function trapStrikes({ item, plan, sourceToken }) {
    const token = sourceToken?.document ?? sourceToken;
    const actor = token?.actor ?? item.actor;
    if (!token || !actor) return;
    const named = String(plan.strike ?? "").toLowerCase();
    const strikes = (actor.system?.actions ?? []).filter((action) => action.type === "strike" && (!named || action.label.toLowerCase().includes(named))).map(({ slug, label }) => ({ slug, label }));
    let targets = [...game.user.targets].map((target) => target.document ?? target).filter((target) => target.id !== token.id);
    if (!targets.length && plan.at === "adjacent") targets = tokensAround(token, 5).map((other) => other.document ?? other);
    const note = (plan.notes ?? []).join(" ") || null;
    if (!strikes.length) await noteToGM(actor, token, [`<strong>${item.name}</strong>: roll its ${plan.strike ? `${plan.strike} ` : ""}Strike from its sheet. ${note ?? ""}`]);
    else for (const target of targets.length ? targets : [null]) await offer({ kind: "strike", item, monster: token, actor, target, strikes, trigger: "set it off", note, free: true });
    if (!plan.initiative) return;
    const combat = token.parent ? runningCombat(token.parent) : null;
    if (!combat) return noteToGM(actor, token, [`<strong>${item.name}</strong>: it rolls initiative (start a combat).`]);
    if (combat.combatants.some((entry) => entry.tokenId === token.id)) return;
    const [joined] = await combat.createEmbeddedDocuments("Combatant", [{ tokenId: token.id, sceneId: token.parent.id, actorId: actor.id, hidden: token.hidden }]);
    await combat.rollInitiative([joined.id], { skipDialog: true, updateTurn: false }).catch(() => noteToGM(actor, token, [`<strong>${item.name}</strong>: roll its initiative.`]));
}

// The whispered offer, unless one for the same monster and creature is still open.
// (Recheck 96) Offers whose use this module now pays: a withdrawal, a critical hit downgraded with no check — (recheck 97) only a timed NPC use
// the module can restore (timedSeconds); any other frequency stays the GM's, as before.
const paysUse = (kind, attack) => kind === "move" || (kind === "flat" && attack?.dc == null && !attack?.or && !attack?.text);

async function offer({ kind, item, monster, actor, target, strikes = [], penalty = 0, trigger, note = null, confirm = null, attack = null, retribution = null, negate = null, survive = null, free = false, ownTurn = false, chooseFrom = null, release = false, skill = null, move = null, noGrab = false, context = null, triggerTarget = false, encounter = undefined }) {
    // (Its trigger window: an open offer from an earlier round of the running encounter doesn't hold this one back.)
    // (Recheck 73: the reacting creature's own encounter when the caller resolved it — not whichever one the GM is viewing.)
    // (Recheck 76: otherwise the started encounter the reacting token is in — every producer at once; a token in none keeps the one in view.)
    // (Recheck 96: Putrid Evanescence's withdrawal, Twist Fate's downgrade — a frequency the module pays: refilled when its time has passed; none
    // left, or an unrecorded one, no offer.)
    if (paysUse(kind, attack) && timedSeconds(item) && Number.isFinite(Number(item.system?.frequency?.value))) {
        await refillTimed(item);
        if (Number(item.system.frequency.value) <= 0 || unrecordedUse.has(item.uuid)) return;
    }
    const combat = encounter !== undefined ? (encounter?.started ? encounter : null) : encounterOf(monster) ?? (game.combat?.started ? game.combat : null);
    // (Recheck 48: one offered as its own turn begins — that turn only, the combatant's own.)
    const window = combat ? { combatId: combat.id, round: combat.round, ...(ownTurn ? { turn: combat.turn, combatantId: combat.combatant?.id ?? null } : {}) } : null;
    const open = !!openCard((flags) => {
        const state = flags[FLAG];
        if (!(state?.status === "open" && state.monster?.tokenUuid === monster.uuid && state.target?.tokenUuid === (target?.uuid ?? undefined) && state.kind === kind)) return false;
        // (Recheck 51: Slough's offer for another condition is its own; the one reaction is still checked as it's used.)
        if (kind === "negate" && state.negate?.itemId !== negate?.itemId) return false;
        // (Recheck 67: a save-in-place offer for another save is its own; the one reaction is still checked as it's used.)
        if (kind === "save-skill" && state.attack?.messageId !== attack?.messageId) return false;
        // (Recheck 79: a Redirect Magic offer for another casting or roll is its own; the same one delivered twice isn't.)
        if (kind === "card" && (state.context?.key ?? null) !== (context?.key ?? null)) return false;
        // (Recheck 72: a Spellblock Ledger offer for another casting is its own.)
        if (kind === "flat" && (state.attack?.castKey ?? null) !== (attack?.castKey ?? null)) return false;
        return !window || !state.window || (state.window.combatId === window.combatId && state.window.round === window.round);
    });
    if (open) return;
    // (Recheck 49, Stir the Spores: not while it recharges.)
    if (kind === "card" && compile(item)?.trigger?.recharge && rechargeWarning(actor, item.name)) return;
    // (Batch 118: a reaction card's own notes — Furious Roar's Stride toward the source and its flat check — for the GM, on the offer.)
    // (Recheck 67: a save-in-place reaction's too — Gadget Defense's lockout, Rhapsodic Flourish's feedback.)
    if (kind === "card" || kind === "save-skill") {
        const extra = (compile(item)?.notes ?? []).filter((line) => !String(note ?? "").includes(line));
        if (extra.length) note = [note, ...extra].filter(Boolean).join(" ");
    }
    const state = {
        kind,
        ability: { name: item.name, uuid: item.uuid },
        monster: { tokenUuid: monster.uuid, actorUuid: actor.uuid, name: monster.name },
        target: target ? { tokenUuid: target.uuid, name: target.name, actorUuid: target.actor?.uuid ?? null } : null,
        trigger,
        strikes: strikes.map(({ slug, label }) => ({ slug, label })),
        penalty,
        note,
        attack,
        retribution,
        ...(negate ? { negate } : {}),
        ...(survive ? { survive } : {}),
        ...(skill ? { skill } : {}),
        ...(move ? { move } : {}),
        ...(free ? { free: true } : {}),
        ...(noGrab ? { noGrab: true } : {}),
        ...(context ? { context } : {}),
        ...(triggerTarget ? { triggerTarget: true } : {}),
        ...(confirm ? { confirm } : {}),
        ...(chooseFrom ? { chooseFrom } : {}),
        ...(release ? { release: true } : {}),
        ...(window ? { window } : {}),
        status: "open",
        result: null
    };
    await ChatMessage.create({ content: offerHTML(state), speaker: ChatMessage.getSpeaker({ actor, token: monster }), whisper: ChatMessage.getWhisperRecipients("GM").map((user) => user.id), flags: { [MODULE_ID]: { [FLAG]: state } } });
}

// --- Using it -------------------------------------------------------------------

function wire(message, html) {
    if (!message?.flags?.[MODULE_ID]?.[FLAG]) return;
    // (Recheck 68: the save an offer answers, brought into view and marked for a moment.)
    for (const link of html.querySelectorAll?.("[data-aar-save]") ?? []) {
        if (link.dataset.aarWired) continue;
        link.dataset.aarWired = "true";
        // (Recheck 70: async — a popout's render is awaited inside the try, its failure falling back.)
        link.addEventListener("click", async (event) => {
            event.preventDefault();
            const target = document.querySelector(`[data-message-id="${link.dataset.aarSave}"]`);
            // (Recheck 69: still in the chat but not drawn — older history after a reload — shown on its own; "gone" only once it's deleted.)
            if (!target) {
                const saved = game.messages?.get?.(link.dataset.aarSave);
                if (!saved) return ui.notifications?.warn?.("That save isn't in the chat log any more (it was deleted).");
                // (Recheck 70/71: a save this user can't see — no popout, no details.)
                if (saved.visible === false || saved.isContentVisible === false) return ui.notifications?.info?.("That save can't be shown here.");
                // (Foundry 13+'s message popout; the older one by its own signature.)
                try {
                    const Popout = globalThis.foundry?.applications?.sidebar?.apps?.ChatPopout;
                    if (Popout) return void (await new Popout({ message: saved }).render({ force: true }));
                    if (globalThis.ChatPopout) return void (await new globalThis.ChatPopout(saved).render(true));
                } catch (error) { console.warn(`${MODULE_ID} | save popout`, error); }
                const roll = saved.rolls?.[0];
                return ui.notifications?.info?.(`${saved.speaker?.alias ?? "The save"}: ${String(saved.flavor ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim()} — rolled ${roll?.total ?? "?"} (save ${String(saved.id).slice(-4)}).`);
            }
            target.scrollIntoView({ behavior: "smooth", block: "center" });
            target.style.outline = "2px solid var(--color-warm-2, orange)";
            setTimeout(() => { target.style.outline = ""; }, 2000);
        });
    }
    for (const button of html.querySelectorAll("[data-aar-reaction]")) {
        if (button.dataset.aarWired) continue;
        button.dataset.aarWired = "true";
        if (!game.user.isGM) {
            button.remove();
            continue;
        }
        button.addEventListener("click", async () => {
            button.disabled = true;
            try {
                await viaActiveGM("reaction", message, { action: button.dataset.aarReaction, slug: button.dataset.slug, targetUuids: [...(game.user.targets ?? [])].map((token) => token.document?.uuid ?? token.uuid).filter(Boolean) });
            } catch (error) {
                ui.notifications.error(`${message.flags[MODULE_ID][FLAG].ability.name}: ${error.message}`);
                console.error(`${MODULE_ID} |`, error);
                button.disabled = false;
            }
        });
    }
}

// (2026-12-20, Astra's full Ability review spec 1: one use at a time per reacting creature across its offers on this client; the offer
// marked in use and read back before anything rolls, so a second GM's view of it refuses; the reaction re-checked inside; a Strike with no
// target or a cancelled roll leaves the offer open and the reaction unspent.)
// (Keyed by the reacting actor — its one reaction budget across its offers; recheck spec 1.)
function use(message, action, slug, targetUuids = null, fromUser = null) {
    const state = message.flags?.[MODULE_ID]?.[FLAG];
    const key = state?.monster?.actorUuid ?? state?.monster?.tokenUuid ?? message.id;
    return queued(`reaction:${key}`, () => useNow(game.messages?.get?.(message.id) ?? message, action, slug, targetUuids, fromUser));
}
async function useNow(message, action, slug, targetUuids = null, fromUser = null) {
    const state = foundry.utils.deepClone(message.flags[MODULE_ID][FLAG]);
    if (state.status !== "open") return;
    if (action === "decline") return settle(message, state, "declined", null);
    // (Recheck spec 4: an offer from an earlier round or another encounter is stale — closed, nothing spent; one made outside an encounter
    // stays usable until an encounter starts.)
    const combat = game.combat?.started ? game.combat : null;
    // (Recheck 73: an offer's moment judged in its own encounter, by id — not the one in view.)
    const windowCombat = state.window ? (game.combats?.get?.(state.window.combatId) ?? (combat?.id === state.window.combatId ? combat : null)) : null;
    if (state.window && windowCombat?.started) {
        if (windowCombat.round !== state.window.round || (state.window.turn !== undefined && (windowCombat.turn !== state.window.turn || (windowCombat.combatant?.id ?? null) !== state.window.combatantId))) return settle(message, state, "declined", "Its moment has passed.");
    } else if (state.window && (!combat || combat.id !== state.window.combatId || combat.round !== state.window.round || (state.window.turn !== undefined && (combat.turn !== state.window.turn || (combat.combatant?.id ?? null) !== state.window.combatantId)))) return settle(message, state, "declined", "Its moment has passed.");
    const monster = await fromUuid(state.monster.tokenUuid);
    const actor = monster?.actor;
    if (!actor) throw new Error(`${state.monster.name} isn't there any more.`);
    // (The presser's own targets — another GM's press brings its own, never this client's selection in their place.)
    if (state.kind === "strike" && !state.target) state.chosenTargets = fromUser && fromUser !== game.user.id ? (targetUuids ?? []) : null;
    if (!state.attack?.free && !state.free && reactionUsed(actor, state.ability?.name ?? null)) return settle(message, state, "declined", `${state.monster.name} has already used its reaction this round.`);
    if (["stunned", "paralyzed", "unconscious", "dead"].some((slug) => actor.hasCondition?.(slug)) || actor.isDead) return settle(message, state, "declined", `${state.monster.name} can't react now.`);
    // (Recheck 51: several creatures' rolls that may be this damage — the GM picks the one that dealt it, or none: nothing spent.)
    if (state.chooseFrom?.length && action !== "decline") {
        const DialogV2 = globalThis.foundry?.applications?.api?.DialogV2;
        const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
        const picked = DialogV2?.wait ? await DialogV2.wait({ window: { title: state.ability.name }, content: `<p>Which creature dealt this damage to ${escape(state.monster.name)}?</p>`, buttons: [...state.chooseFrom.map((entry, index) => ({ action: String(index), label: escape(entry.name) })), { action: "none", label: "None of them" }], rejectClose: false }).catch(() => null) : null;
        // (Recheck 56: the picker closed unanswered — open, nothing spent; "None of them" declines.)
        if (picked == null && DialogV2?.wait) return;
        const chosen = /^\d+$/.test(String(picked ?? "")) ? state.chooseFrom[Number(picked)] : null;
        if (!chosen) return settle(message, state, "declined", DialogV2?.wait ? "The GM picked none of them." : "Who dealt it couldn't be asked; use it by hand if it happened.");
        // (Recheck 53: the picked roll must be damage of a type the reaction needs, where it names some.)
        const wanted = (await fromUuid(state.ability.uuid).then((item) => (item ? compile(item) : null)).catch(() => null))?.trigger?.damageTypes ?? [];
        const physical = ["bludgeoning", "piercing", "slashing"];
        // (Recheck 54: each of that roller's rolls — none of the type, declined; all of it, on; some, the GM says which it was.)
        const fits = (types) => types.some((type) => wanted.includes(type) || (wanted.includes("physical") && physical.includes(type)));
        // (An offer from before recheck 54 holds one flat list of types.)
        const rolls = (typeof chosen.types?.[0] === "string" ? [chosen.types] : chosen.types ?? []).filter((types) => types?.length);
        if (wanted.length && rolls.length && !rolls.some(fits)) return settle(message, state, "declined", `${chosen.name}'s roll wasn't ${wanted.join(" or ")} damage; nothing is spent.`);
        if (wanted.length && rolls.length && !rolls.every(fits)) {
            const yes = DialogV2?.confirm ? await DialogV2.confirm({ window: { title: state.ability.name }, content: `<p>Was the damage ${escape(chosen.name)} dealt ${escape(wanted.join(" or "))} damage?</p>`, rejectClose: false }).catch(() => null) : false;
            // (Recheck 56: closed unanswered — the offer stays open, nothing spent; asked again on the next press.)
            if (yes == null) return;
            if (!yes) return settle(message, state, "declined", `Not ${wanted.join(" or ")} damage (or it couldn't be asked); nothing is spent.`);
        }
        state.target = { tokenUuid: chosen.tokenUuid, name: chosen.name };
        state.triggerTarget = true;
        delete state.chooseFrom;
    }
    // (Recheck 53, Scorching Gaze: the attacker may let go of its weapon — then the reaction is spent with no damage; the GM's cancel spends nothing.)
    if (state.release && action !== "decline") {
        const DialogV2 = globalThis.foundry?.applications?.api?.DialogV2;
        const name = String(state.target?.name ?? "The attacker").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
        const answer = DialogV2?.wait ? await DialogV2.wait({ window: { title: state.ability.name }, content: `<p>Does ${name} keep hold of its weapon, or Release it (a free action) to take no damage?</p>`, buttons: [{ action: "keep", label: "Keeps hold" }, { action: "release", label: "Releases it" }, { action: "cancel", label: "Cancel" }], rejectClose: false }).catch(() => null) : null;
        if (answer === "release") {
            await markUsed(actor, monster, state.ability?.name ?? null, windowCombat?.started ? windowCombat : undefined); // (Recheck 75: its own encounter.)
            return settle(message, state, "used", `${state.ability.name}: ${state.target?.name ?? "the attacker"} let go of its weapon — no damage.`);
        }
        if (answer !== "keep") {
            if (!DialogV2?.wait) return settle(message, state, "declined", "It couldn't be asked; use it by hand if it happened.");
            return;
        }
    }
    // (Recheck 9: a trigger the module can't see whole — the damage dealt — asked of the GM before anything's spent.)
    if (state.confirm && action !== "decline") {
        const DialogV2 = globalThis.foundry?.applications?.api?.DialogV2;
        const yes = DialogV2?.confirm ? await DialogV2.confirm({ window: { title: state.ability.name }, content: `<p>${String(state.confirm).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character])}</p>`, rejectClose: false }).catch(() => null) : false;
        // (Recheck 55: the question closed without an answer — the offer stays open, nothing spent.)
        if (yes == null && DialogV2?.confirm) return;
        if (!yes) return settle(message, state, "declined", DialogV2?.confirm ? "The GM said its trigger didn't happen." : "Its trigger couldn't be confirmed; use it by hand if it happened.");
    }
    if (state.kind === "strike" && state.target && !(await fromUuid(state.target.tokenUuid).catch(() => null))) throw new Error(`${state.target.name} isn't there any more; nothing was rolled and the reaction isn't spent.`);
    await message.update({ [`flags.${MODULE_ID}.${FLAG}`]: { ...state, status: "using" } });
    if ((game.messages?.get?.(message.id) ?? message).flags?.[MODULE_ID]?.[FLAG]?.status !== "using") throw new Error("This offer couldn't be marked in use; nothing was rolled.");
    // (Recheck 74: the offer's own encounter, for its reaction mark and recharge.)
    try { return await useClaimed(message, state, actor, monster, slug, windowCombat?.started ? windowCombat : undefined); }
    catch (error) { await message.update({ [`flags.${MODULE_ID}.${FLAG}`]: { ...state, status: "open" } }).catch(() => null); throw error; }
}
async function useClaimed(message, state, actor, monster, slug, encounter = undefined) {
    let result;
    // (Recheck 59: the ability compiled once, for the card branches that dispatch on its kind.)
    const builtKind = state.kind === "card" ? (await fromUuid(state.ability.uuid).then((item) => (item ? compile(item) : null)).catch(() => null))?.builtin : undefined;
    if (state.kind === "strike") {
        result = await rollStrike(state, actor, slug);
        // (Batch 299: a free Strike doesn't spend the reaction — an initiative Strike, a trap's at each creature.)
        if (state.free) return settle(message, state, "used", result);
    } else if (state.kind === "resist") {
        // Liquefy, Chipping Scales (batch 71): the damage it resisted back as Hit Points; what lasts as PF2e effects; a use spent.
        const hp = actor.system?.attributes?.hp;
        const lines = [];
        // (Recheck 52: the damage it kept off, entered by the GM where it can't be read — none given, nothing spent.)
        if (state.retribution.ask) {
            const DialogV2 = globalThis.foundry?.applications?.api?.DialogV2;
            const name = String(state.monster.name ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
            const said = DialogV2?.prompt ? await DialogV2.prompt({ window: { title: state.ability.name }, content: `<p>How much more damage would its resistance have kept off ${name} (Hit Points, not temporary ones; at most ${state.retribution.ask.max})?</p><input type="number" name="amount" min="0" max="${state.retribution.ask.max}" value="0">`, ok: { label: "Use it", callback: (event, button) => Number(button.form.elements.amount.value) }, rejectClose: false }).catch(() => null) : null;
            if (!Number.isFinite(said) || said < 0) throw new Error(`${state.ability.name}: how much it kept off wasn't given; nothing is spent.`);
            state.retribution = { ...state.retribution, restore: Math.min(said, state.retribution.ask.max) };
        }
        if (hp && state.retribution.restore > 0) {
            const value = Math.min(hp.max, hp.value + state.retribution.restore);
            await actor.update({ "system.attributes.hp.value": value });
            lines.push(`${state.monster.name} resists ${state.retribution.restore} damage (back to ${value} HP).`);
        }
        const item = await fromUuid(state.ability.uuid);
        const plan = item ? compile(item) : null;
        // (Batch 152, Overcharge: Quickened for its rolled rounds.)
        let quickened = null;
        if (plan?.quickened) {
            const roll = await new Roll(String(plan.quickened)).evaluate();
            const template = game.pf2e.ConditionManager.getCondition("quickened");
            quickened = template ? { rounds: roll.total, uuid: template._stats?.compendiumSource ?? template.sourceId ?? template.uuid, img: template.img } : null;
        }
        const effects = resistEffects(plan, { name: state.ability.name, img: item?.img ?? null, quickened, rank: state.retribution?.rank ?? null, type: state.retribution?.type ?? null });
        if (effects.length) {
            await actor.createEmbeddedDocuments("Item", effects);
            lines.push(effects.map((effect) => effect.name).join(", ") + " on it.");
        }
        const left = Number(item?.system?.frequency?.value);
        if (item && Number.isFinite(left)) await item.update({ "system.frequency.value": Math.max(0, left - 1) });
        result = lines.join(" ") || "Nothing to resist.";
    } else if (state.kind === "retribution") {
        // The resistance after the fact: the damage it would have kept off, back as Hit Points.
        const ally = await fromUuid(state.retribution.ally.actorUuid);
        const hp = ally?.system?.attributes?.hp;
        const lines = [];
        if (hp && state.retribution.restore > 0) {
            const value = Math.min(hp.max, hp.value + state.retribution.restore);
            await ally.update({ "system.attributes.hp.value": value });
            lines.push(`${state.retribution.ally.name} resists ${state.retribution.restore} damage (back to ${value} HP).`);
        }
        if (action === "strike") lines.push(await rollStrike(state, actor, slug));
        result = lines.join(" ") || "Nothing to resist.";
    } else if (state.kind === "recharge") {
        // (Batch 100: its recharge effect gone, the ability ready.)
        const ended = await endRecharge(actor, state.move?.recharges ?? "");
        result = `${state.ability.name}: ${state.move?.recharges ?? "it"} ${ended ? "recharges" : "is ready"}; use it now from its sheet.`;
    } else if (state.kind === "upgrade") {
        // (A free action: a use of its frequency, not its reaction.)
        const item = await fromUuid(state.ability.uuid);
        const left = Number(item?.system?.frequency?.value);
        if (item && Number.isFinite(left)) await item.update({ "system.frequency.value": Math.max(0, left - 1) });
        return settle(message, state, "used", `${state.ability.name}: the hit is a critical hit; roll its critical damage from the attack card.`);
    } else if (state.kind === "intercept") {
        // (Batch 106: the ward's Hit Points back, the damage on the guard.)
        const ward = await fromUuid(state.retribution.ally.actorUuid);
        const hp = ward?.system?.attributes?.hp;
        if (hp) await ward.update({ "system.attributes.hp.value": Math.min(hp.max, hp.value + state.retribution.restore) });
        await actor.applyDamage({ damage: state.retribution.taken, token: monster, skipIWR: !!state.retribution.unreduced });
        result = `${state.monster.name} takes ${state.retribution.taken} damage in place of ${state.retribution.ally.name}.`;
    } else if (state.kind === "siphon") {
        // (Batch 195, Siphon Life: its temporary Hit Points, rolled; the healing at its least is the GM's.)
        const item = await fromUuid(state.ability.uuid);
        const plan = item ? compile(item) : null;
        let gained = 0;
        if (plan?.tempHp) {
            const roll = await new Roll(String(plan.tempHp)).evaluate();
            await roll.toMessage({ flavor: `${state.ability.name}: temporary Hit Points`, speaker: ChatMessage.getSpeaker({ actor, token: monster }) });
            gained = roll.total;
            if (gained > (Number(actor.system?.attributes?.hp?.temp) || 0)) await actor.update({ "system.attributes.hp.temp": gained });
        }
        result = plan?.selfHeal === "full" ? `The creature regains only half: ${state.monster.name} regains the full amount.` : plan?.share ? `The healing is split: give ${state.monster.name} the rest as temporary Hit Points.` : `The healing is at its least: each die 1, flat values halved.${gained ? ` ${state.monster.name} gains ${gained} temporary Hit Points.` : ""}`;
    } else if (state.kind === "rescue") {
        // (Batch 106: the ally back up — 1 HP or the Hit Points it restores — its unconscious and dying gone; doomed where it says so.)
        const ally = state.target ? (await fromUuid(state.target.tokenUuid))?.actor : null;
        if (!ally) throw new Error(`${state.target?.name ?? "The ally"} isn't there any more.`);
        const rule = state.survive ?? { hp: 1 };
        const max = Number(ally.system?.attributes?.hp?.max) || 1;
        const hp = typeof rule.hp === "string" ? (await new Roll(rule.hp).evaluate()).total : rule.back ? Number(rule.hp) || 0 : Number(rule.hp) || 1;
        await ally.update({ "system.attributes.hp.value": Math.max(rule.back ? 0 : 1, Math.min(max, hp)) });
        for (const slug of ["unconscious", "dying"]) if (ally.hasCondition?.(slug)) await ally.decreaseCondition(slug, { forceRemove: true }).catch(() => null);
        if (ally.statuses?.has?.("dead")) await Promise.resolve(ally.toggleStatusEffect?.("dead", { active: false })).catch(() => null);
        if (rule.doomed) await ally.increaseCondition("doomed", { value: rule.doomed }).catch(() => null);
        // (Batch 195, Reawaken!: back at 0 HP — Dying, or stable and unconscious.)
        if (rule.back && rule.dying) await ally.increaseCondition("dying", { value: rule.dying }).catch(() => null);
        if (rule.back && rule.stable) await ally.increaseCondition("unconscious").catch(() => null);
        const combatant = game.combat?.combatants.find((entry) => entry.tokenId === state.target.tokenUuid.split(".").pop());
        if (combatant?.defeated) await combatant.update({ defeated: false });
        const item = await fromUuid(state.ability.uuid);
        const left = Number(item?.system?.frequency?.value);
        if (rule.perDay && item && Number.isFinite(left)) await item.update({ "system.frequency.value": Math.max(0, left - 1) });
        result = `${state.target.name} is back at ${ally.system?.attributes?.hp?.value ?? 1} HP${rule.back && rule.dying ? `, Dying ${rule.dying}` : rule.back && rule.stable ? ", stable" : ""}.`;
    } else if (state.kind === "move") {
        // (Batch 98: where it goes is the GM's.)
        // (Recheck 96, Putrid Evanescence: its use checked at the queued Use and spent, verified.)
        const used = await fromUuid(state.ability.uuid);
        stillOwned(used, state.ability.name, actor);
        const paid = timedSeconds(used) ? used : null;
        if (paid) await useLeft(paid, state.ability.name);
        result = `${state.monster.name} uses ${state.ability.name}: ${state.note ?? "move its token."}`;
        if (paid && Number.isFinite(Number(paid.system?.frequency?.value))) await spendUse(paid, state.ability.name);
    } else if (state.kind === "skill") {
        // (Batch 88: PF2e's maneuver as a card on the creature, its penalty or bonus on the check.)
        const item = await fromUuid(state.ability.uuid);
        const target = state.target ? await fromUuid(state.target.tokenUuid) : null;
        if (!item || !target) throw new Error("The creature or the ability is gone.");
        // (Recheck 53: on the creature that set it off, fixed; no card posted, nothing spent.)
        const posted = await postSkillCard({ skill: state.skill.slug, shift: state.skill.shift ?? 0, item, sourceActor: actor, sourceToken: monster, tokens: [target.object ?? target], lock: true });
        if (!posted) throw new Error(`${state.ability.name}: its ${state.skill.slug} card couldn't be posted; the reaction isn't spent.`);
        result = `${state.ability.name}: its ${state.skill.slug.replace(/^\w/, (letter) => letter.toUpperCase())} card is posted.`;
    } else if (state.kind === "card" && builtKind === "conjure") {
        // (Batch 297: creatures it summons — its card, or the GM's choice first.)
        const item = await fromUuid(state.ability.uuid);
        await startConjure({ item, plan: compile(item), sourceToken: monster, context: state.context ?? {} });
        result = `${state.ability.name}: its creatures are summoned (or its card asks first).`;
        if (state.free) return settle(message, state, "used", result);
    } else if (state.kind === "card" && !["zone", "conjure", undefined].includes(builtKind)) {
        // (Batch 300: a reaction whose plan is one of the module's own kinds — a spell cast, a choice of ways, an effect on itself — played as from
        // its sheet, at the creature that set it off.)
        const item = await fromUuid(state.ability.uuid);
        const target = state.target ? await fromUuid(state.target.tokenUuid).catch(() => null) : null;
        // (Recheck 58: a way-picker on the creature that set it off — posted with that creature, the GM's own targets untouched; gone, or no
        // picker posted, nothing is spent.)
        const builtPlan = item ? compile(item) : null;
        if (builtPlan?.hitAction === "punish") {
            if (!target || target.actor?.uuid !== state.target.actorUuid || !await playAbility(item, builtPlan, monster, [target])) throw new Error("No eligible unarmed Strike. The reaction isn't spent.");
            result = "Make an unarmed Strike against the triggering creature.";
        } else if (builtPlan?.builtin === "modes") {
            if (state.target && !target) throw new Error(`${state.target.name} isn't on the scene any more; the reaction isn't spent.`);
            const picker = await postModeCard({ plan: builtPlan, item, sourceToken: monster.object ?? monster, tokens: target ? [target.object ?? target] : [] });
            if (!picker) throw new Error(`${state.ability.name}: its card couldn't be posted; the reaction isn't spent.`);
            result = `${state.ability.name}: its ways are posted${target ? ` for ${target.name}` : ""}.`;
            if (state.free) return settle(message, state, "used", result);
        } else {
        if (target?.object) target.object.setTarget(true, { releaseOthers: true, groupSelection: false });
        await item.toMessage(undefined, { speaker: ChatMessage.getSpeaker({ token: monster }) });
        result = `${state.ability.name}: played${target ? ` at ${target.name}` : ""}.`;
        if (state.free) return settle(message, state, "used", result);
        }
    } else if (state.kind === "card" && builtKind === "zone") {
        // (Batch 256: an area that lasts, Cloud of Allergens' as it rolls initiative — its Region and card.)
        const item = await fromUuid(state.ability.uuid);
        await startZone({ item, plan: compile(item), sourceToken: monster });
        result = `${state.ability.name}: its area is made.`;
        if (state.free) return settle(message, state, "used", result);
    } else if (state.kind === "card") {
        // Its card: on the attacker, the creatures in its emanation, or the GM's targets.
        const item = await fromUuid(state.ability.uuid);
        let plan = item ? compile(item) : null;
        // (Recheck 49: still recharging as it's used — an offer left open from before — isn't spent.)
        if (plan?.trigger?.recharge && rechargeWarning(actor, item.name)) throw new Error(`${state.ability.name} is still recharging; the reaction isn't spent.`);
        // (Trigger family, Share Pain and Splatter: as much as it took — half of it, or its part of one type — filled in now.)
        // (Recheck 50: its part of a type only from a roll aimed at it that's all that type (then what it took, weakness and resistance counted);
        // otherwise the GM says how much; none — the save still made, for its rider (Share Pain's Sickened), with no damage.)
        if (plan?.fromTrigger && plan.resolution?.sharedDamage?.components?.length) {
            const took = Number(state.context?.damage) || 0;
            const rolled = state.context?.rolled;
            let part = took;
            if (plan.fromTrigger.of && !(rolled?.length && rolled.every((entry) => entry.type === plan.fromTrigger.of))) {
                const DialogV2 = globalThis.foundry?.applications?.api?.DialogV2;
                const guess = rolled?.length ? Math.min(took, rolled.filter((entry) => entry.type === plan.fromTrigger.of).reduce((sum, entry) => sum + (Number(entry.total) || 0), 0)) : took;
                const said = DialogV2?.prompt ? await DialogV2.prompt({ window: { title: state.ability.name }, content: `<p>How much ${plan.fromTrigger.of} damage did ${state.monster.name} take from it (after resistance and weakness)?</p><input type="number" name="amount" min="0" value="${guess}">`, ok: { label: "Use it", callback: (event, button) => Number(button.form.elements.amount.value) }, rejectClose: false }).catch(() => null) : null;
                if (!Number.isFinite(said) || said < 0) throw new Error(`${state.ability.name}: how much ${plan.fromTrigger.of} damage it took wasn't given; the reaction isn't spent.`);
                part = said;
            }
            const amount = Math.floor(part * (Number(plan.fromTrigger.fraction) || 1));
            // (Recheck 51: nonlethal — the item trait for predicates that key on it, and said on the card; PF2e's own damage application has no
            // case for it, so a target's nonlethal immunity, resistance or weakness is told to the GM, not applied.)
            const options = plan.fromTrigger.nonlethal ? { damageOptions: [...new Set([...(plan.damageOptions ?? []), "item:trait:nonlethal"])] } : {};
            if (plan.fromTrigger.nonlethal) {
                const victim = state.target ? (await fromUuid(state.target.tokenUuid).catch(() => null))?.actor : null;
                const attributes = victim?.system?.attributes ?? {};
                const defenses = [["immunities", "immune to"], ["resistances", "resistant to"], ["weaknesses", "weak to"]].flatMap(([key, words]) => (attributes[key] ?? []).filter((entry) => ["nonlethal", "nonlethal-attacks"].includes(entry?.type)).map((entry) => `${words} ${entry.type.replace("-", " ")}${entry.value ? ` ${entry.value}` : ""}`));
                plan = { ...plan, showNotes: true, notes: [...(plan.notes ?? []), ...(defenses.length ? [`${state.target.name} is ${defenses.join(", ")} — PF2e won't apply that here; the GM adjusts it.`] : [])] };
            }
            if (amount > 0) plan = { ...plan, ...options, resolution: { ...plan.resolution, sharedDamage: { ...plan.resolution.sharedDamage, components: [{ ...plan.resolution.sharedDamage.components[0], formula: `${amount}[${plan.fromTrigger.type}]` }] } } };
            else if (!Object.values(plan.resolution.outcomes).some((row) => row?.effects?.length)) throw new Error(`${state.ability.name}: none of that damage to send back; the reaction isn't spent.`);
            else {
                const none = { mode: "none", multiplier: 0, sourceComponentIds: [] };
                const outcomes = Object.fromEntries(Object.entries(plan.resolution.outcomes).map(([degree, row]) => [degree, { ...row, damage: { ...none } }]));
                plan = { ...plan, showNotes: true, notes: [...(plan.notes ?? []), "No damage to send back; the save is for its other result."], resolution: { ...plan.resolution, sharedDamage: null, outcomes } };
            }
        }
        // (Trigger family, Redirect Magic: its dice per spell rank, of the spell's damage type when it had one; the rank asked when unknown.)
        if (plan?.perRank) {
            // (Recheck 81: the caster's token still that caster — checked before and after the rank prompt; otherwise nothing spent.)
            const sameCaster = async () => {
                const now = state.target?.tokenUuid ? await Promise.resolve(fromUuid(state.target.tokenUuid)).catch(() => null) : null;
                if (state.context?.casterActor && now?.actor?.uuid !== state.context.casterActor) throw new Error(`${state.target?.name ?? "The caster"}'s token is now another creature; the reaction isn't spent.`);
            };
            await sameCaster();
            let rank = Number(state.context?.rank);
            if (!(Number.isInteger(rank) && rank >= 1)) {
                const DialogV2 = globalThis.foundry?.applications?.api?.DialogV2;
                const said = DialogV2?.prompt ? await DialogV2.prompt({ window: { title: state.ability.name }, content: `<p>What rank was the spell?</p><input type="number" name="rank" min="1" max="10" value="1" autofocus>`, ok: { label: "Use", callback: (_event, button) => Number(button.form.elements.rank.value) }, rejectClose: false }) : null;
                if (!(Number.isInteger(said) && said >= 1 && said <= 10)) throw new Error(`${state.ability.name}: the spell's rank wasn't given; the reaction isn't spent.`);
                rank = said;
            }
            await sameCaster();
            const type = state.context?.damageType || plan.perRank.type;
            const formula = `${rank * plan.perRank.count}${plan.perRank.die}[${type}]`;
            const outcomes = Object.fromEntries(Object.entries(plan.resolution.outcomes).map(([degree, row]) => [degree, row?.damage?.mode === "formulas" ? { ...row, damage: { ...row.damage, formulas: [{ formula }] } } : row]));
            plan = { ...plan, resolution: { ...plan.resolution, outcomes } };
        }
        if (!plan?.resolution) throw new Error("Its results aren't readable any more.");
        // (Recheck 9, Bolster the Wounded: its healing of itself — still hurt as it's used, the roll posted (and, capped, written) before it counts.)
        if (plan.resolution.kind === "healing" && plan.targeting?.target === "self") {
            const hp = actor.system?.attributes?.hp ?? {};
            if (plan.trigger?.wounded && !(Number(hp.value) < Number(hp.max))) throw new Error(`${state.monster.name} is at maximum HP; the reaction isn't spent.`);
            const posted = await healSelf(item, plan, monster, null);
            if (!posted) throw new Error(`${state.ability.name}: nothing was healed; the reaction isn't spent.`);
            result = `${state.ability.name}: its healing is rolled.`;
            if (state.free) return settle(message, state, "used", result);
            await markUsed(actor, monster, state.ability?.name ?? null, encounter); // (Recheck 75: its own encounter.)
            return settle(message, state, "used", result);
        }
        const target = state.target ? await fromUuid(state.target.tokenUuid) : null;
        if (plan.snagPenalty) plan = await snagCheck(plan);
        if (plan.snagPenalty || plan.painfulWound)
            plan = { ...plan, targeting: { ...plan.targeting, target: "the triggering creature" } };
        const area = plan.targeting?.area;
        // (Its own Strike's: the creature it hit, or around it: "a 10-foot burst centered on the target".)
        // (Batch 82: a PF2e effect on itself, Curl Up's; on its allies with no area, Brutal Rally's "All allies that can see the gang
        // leader": its allies in the encounter.)
        const applications = plan.resolution.kind === "effect" ? plan.resolution.applications ?? [] : [];
        const ownEffect = applications.length > 0 && applications.every((application) => application.recipients === "self");
        const allyEffect = !area && applications.some((application) => application.recipients === "allies-in-area");
        const running = allyEffect ? runningCombat(monster.parent) : null;
        const taking = running ? inEncounter(running) : new Set();
        const tokens = plan.targeting?.target === "self" || ownEffect ? [monster.object ?? monster]
            : allyEffect ? monster.parent.tokens.filter((token) => taking.has(token.id) && token.id !== monster.id && !token.hidden && token.disposition === monster.disposition && token.actor && !token.actor.isDead).map((token) => token.object ?? token)
            // (Batch 132: "an adjacent creature", Electric Reflexes — the offer's creature when it was beside it; live check of batch 254, Objection!'s
            // "the triggering creature".)
            // (Batch 287, Septic Invasion: "the creature it damaged", "the creature its Strike hit" and the like — the one that set it off too.)
            : ["the attacker", "the creature the Strike hits", "an adjacent creature", "the triggering creature", "the creature it damaged", "the creature it hit", "the creature its Strike hit", "the creature its Strike damaged"].includes(plan.targeting?.target) ? (target ? [target.object ?? target] : [])
            // (Batch 300: one creature, and the offer's is it — Consume Soul's dying creature.)
            : state.triggerTarget && !area && target?.object ? [target.object]
            : area?.around === "target" && target ? [target.object ?? target, ...tokensAround(target, Number(area.value) || 0)].filter((token) => token.id !== monster.id)
            // (Recheck 47, Blood Storm: "adjacent creatures" — every one, hidden ones too, as the card's Refresh finds them; a hidden one makes the card the GMs'.)
            : plan.targeting?.around ? areaRecipients(plan, monster.object ?? monster) ?? []
            : area?.type === "emanation" ? tokensAround(monster, Number(area.value) || 0, { foes: !!area.foes }) : [];
        // (Recheck 43: on the one creature that set it off — the token document where it isn't drawn (a GM on another scene); gone, nothing is
        // posted or spent; the card's creature fixed.)
        // (Recheck 49: "the attacker" of a hit or of damage on it too — that creature, fixed; gone, nothing spent.)
        // (Recheck 91, Voltaic Surge: the creature its own Strike hit — that one, fixed; gone or now another creature, nothing posted or spent.)
        const STRUCK = ["the creature the Strike hits", "the creature it damaged", "the creature it hit", "the creature its Strike hit", "the creature its Strike damaged"];
        const onTrigger = !area && !ownEffect && !allyEffect && (plan.targeting?.target === "the triggering creature" || (plan.targeting?.target === "the attacker" && ["escape-failed", "escaped", "hit-by", "damaged"].includes(plan.trigger?.event)) || (STRUCK.includes(plan.targeting?.target) && plan.trigger?.event === "own-strike"));
        if (onTrigger && !tokens.length) throw new Error(`${state.target?.name ?? "The triggering creature"} isn't on the scene any more; the reaction isn't spent.`);
        if (onTrigger && state.target?.actorUuid && tokens[0]?.actor?.uuid !== state.target.actorUuid) throw new Error(`${state.target.name ?? "The triggering creature"}'s token is now another creature; the reaction isn't spent.`);
        // (Recheck 91: its use checked again in the queue — none left, or one whose debit wasn't recorded, nothing posted or spent.)
        const counted = plan?.trigger?.event === "own-strike" && item && Number.isFinite(Number(item.system?.frequency?.value));
        if (plan?.trigger?.event === "own-strike") await useLeft(item, state.ability.name);
        const cardPlan = onTrigger ? { ...plan, lockTargets: true } : plan;
        // (Recheck 63: no card posted — nothing spent, the offer open to try again.)
        const posted = applications.length ? await postEffectCard({ plan: cardPlan, item, sourceActor: actor, sourceToken: monster, tokens: ownEffect ? [] : tokens }) : await postCard({ plan: cardPlan, item, sourceActor: actor, sourceToken: monster, tokens, cause: state.free ? "free action" : "reaction" });
        if (!posted) throw new Error(`${state.ability.name}: its card couldn't be posted; the reaction isn't spent.`);
        // (Follow-up audit, Voltaic Surge: an own-Strike reaction with PF2e's frequency — a use of it spent once its card is posted. Recheck 91: read back;
        // a debit that failed or was vetoed doesn't undo the posted card — the GM is told, and it isn't offered again this encounter.)
        if (counted) await spendUse(item, state.ability.name);
        result = applications.length ? `${state.ability.name}: its effect card is posted${ownEffect || tokens.length ? "; Apply gives the effect" : "; target the creatures it affects, then Use my targets"}.` : tokens.length ? `${state.ability.name}: its card is posted.` : `${state.ability.name}: its card is posted; target the creatures it affects, then Use my targets.`;
        // (A free action doesn't use the reaction.)
        if (state.free) return settle(message, state, "used", result);
    } else if (state.kind === "reroll") {
        // Cat's Luck (batch 53): the save rerolled through PF2e, the better kept; a use of its frequency spent.
        const save = game.messages.get(state.attack.messageId);
        if (!save) throw new Error("The saving throw is gone.");
        // (Recheck 96, Avatar's Resistance: its use checked at the queued Use, refilled when its time has passed; spent verified.)
        const item = await fromUuid(state.ability.uuid);
        await useLeft(item, state.ability.name, { owner: actor });
        await game.pf2e.Check.rerollFromMessage(save, { keep: state.attack.keep ?? "higher" });
        if (item && Number.isFinite(Number(item.system?.frequency?.value))) await spendUse(item, state.ability.name);
        result = `${state.ability.name}: the save is rerolled, ${state.attack.keep === "new" ? "the new result taken" : "keeping the better"}.`;
        if (state.free) return settle(message, state, "used", result);
    } else if (state.kind === "save-skill") {
        // (Batch 168, Drowning Drone: its skill check rolled through PF2e against the save's DC; the higher total resolves the effect, for the GM
        // to apply.)
        const statistic = actor.getStatistic?.(state.skill.slug) ?? actor.skills?.[state.skill.slug];
        if (!statistic) throw new Error(`${state.monster.name} has no ${state.skill.slug} modifier.`);
        const item = await fromUuid(state.ability.uuid);
        const roll = await statistic.roll({ dc: { value: state.attack.dc, label: "The save's DC" }, skipDialog: true, ...(item ? { item } : {}) });
        if (!Number.isFinite(roll?.total)) throw new Error("The check wasn't rolled.");
        // (Recheck 67: PF2e's own degree when it gives one — adjustments such as a feat's included — else from the total and the natural die.)
        const pf2eDegree = roll.options?.degreeOfSuccess ?? roll.degreeOfSuccess;
        const after = Number.isInteger(pf2eDegree) && pf2eDegree >= 0 && pf2eDegree <= 3 ? DEGREES[pf2eDegree] : degreeOf(roll.total, state.attack.dc, roll.dice?.[0]?.total ?? null);
        // (Batch 263, Rhapsodic Flourish: its check in place of the save, whatever it rolls.)
        result = state.attack.instead
            ? `${state.ability.name}: its ${state.skill.slug} check (${roll.total}) replaces the save, so the save is ${degreeWords(after, true)}. Apply that result instead.`
            : roll.total > state.attack.total
            ? after === state.attack.before
                ? `${state.ability.name}: ${roll.total} beats the save's ${state.attack.total}, but it's still ${degreeWords(after, true)}.`
                : `${state.ability.name}: ${roll.total} beats the save's ${state.attack.total}, so the save is ${degreeWords(after, true)}. Apply that result instead.`
            : `${state.ability.name}: ${roll.total} doesn't beat the save's ${state.attack.total}; the save stands.`;
    } else if (state.kind === "initiative") {
        // (Batch 170, Guide's Warning: its allies' rolled initiative that much higher — the circumstance bonus their rolls were due; the turn
        // order follows.)
        const combat = runningCombat(monster.parent);
        // (Batch 178, Warning Ears: only its allies within that distance.)
        const grid = gridOf(monster.parent);
        const near = (entry) => !state.attack.within || (entry.token && feetBetween(monster, entry.token, grid) <= state.attack.within);
        // (Batch 260, All This Has Happened Before: its own initiative instead.)
        const allies = (combat?.combatants.contents ?? []).filter((entry) => (state.attack.self ? entry.tokenId === monster.id : entry.tokenId !== monster.id && entry.token?.disposition === monster.disposition && near(entry)) && Number.isFinite(entry.initiative));
        if (allies.length) await combat.updateEmbeddedDocuments("Combatant", allies.map((entry) => ({ _id: entry.id, initiative: entry.initiative + state.attack.value })));
        result = allies.length ? `${state.ability.name}: +${state.attack.value} to the initiative of ${allies.map((entry) => entry.name).join(", ")}.` : `${state.ability.name}: ${state.attack.self ? "it hasn't" : "none of its allies has"} rolled initiative.`;
        if (state.free) return settle(message, state, "used", result);
    } else if (state.kind === "boost") {
        // Golden Luck, Word of Wisdom (batch 53): one degree better, for the GM to apply; a use of its frequency spent (batch 65).
        const item = await fromUuid(state.ability.uuid);
        const left = Number(item?.system?.frequency?.value);
        if (item && Number.isFinite(left)) await item.update({ "system.frequency.value": Math.max(0, left - 1) });
        result = `${state.ability.name}: ${state.note ?? "one degree better."}`;
        if (state.free) return settle(message, state, "used", result);
    } else if (state.kind === "negate") {
        // Shake It Off (batch 49): the condition it was about to be affected by, removed; a use of its frequency spent.
        // (Batch 226, Fearless Rush: only lowered.)
        // (Trigger family, Slough: its flat check first, rolled in chat; the condition ends only on a success — the reaction spent either way.)
        let shed = true;
        // (Recheck 96, Dogged Persistence: its use checked at the queued Use, refilled when its time has passed; spent verified.)
        const used = await fromUuid(state.ability.uuid);
        await useLeft(used, state.ability.name, { owner: actor });
        // (Recheck 51: the very condition it was offered for, still on it — gone already, nothing rolled or spent.)
        const condition = state.negate.reduceBy ? null : actor.items.get(state.negate.itemId);
        if (!state.negate.reduceBy && !condition) return settle(message, state, "declined", `${state.negate.name} is already gone; nothing was rolled or spent.`);
        if (state.negate.flat) {
            const roll = await new Roll("1d20").evaluate();
            const words = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
            await roll.toMessage?.({ speaker: ChatMessage.getSpeaker({ actor, token: monster }), flavor: `<strong>${words(state.ability.name)}</strong>: DC ${state.negate.flat} flat check to end ${words(state.negate.name)}` }, { rollMode: "gmroll" });
            shed = roll.total >= state.negate.flat;
        }
        if (!shed) result = `${state.ability.name}: the flat check failed; ${state.negate.name} stays.`;
        else if (state.negate.reduceBy) for (let step = 0; step < state.negate.reduceBy; step++) await actor.decreaseCondition(state.negate.slug);
        else await condition.delete().catch((error) => console.warn(`${MODULE_ID} |`, error));
        // (Recheck 51: read back — a condition PF2e keeps (granted by another item) stays, and the GM's told so; the roll stands.)
        const stays = shed && !state.negate.reduceBy && actor.items.get(state.negate.itemId);
        if (used && Number.isFinite(Number(used.system?.frequency?.value))) await spendUse(used, state.ability.name);
        if (stays) result = `${state.ability.name}: ${state.negate.flat ? "the flat check succeeded, but " : ""}${state.negate.name} couldn't be removed (something else grants it) — it stays; the GM removes its source.`;
        else if (shed) result = state.negate.reduceBy ? `${state.ability.name}: ${state.negate.name} is ${state.negate.reduceBy} lower.` : state.negate.flat ? `${state.ability.name}: the flat check succeeded; ${state.negate.name} ends.` : `${state.ability.name}: ${state.negate.name} is negated.`;
    } else if (state.kind === "ac") {
        // (Batch 81: a higher Escape DC, Tighten Coils: the creature stays held on a failure.)
        result = state.attack.what === "Escape DC"
            ? `${state.ability.name}: the Escape DC ${state.attack.value} higher makes it ${degreeWords(state.attack.after, true)}.${["failure", "criticalFailure"].includes(state.attack.after) ? ` ${state.target?.name ?? "The creature"} stays held.` : ""}`
            : state.attack.what === "to the save"
                // (Batch 87, Occult Ward: the save's result, for the GM to apply.)
                ? `${state.ability.name}: +${state.attack.value} to the save makes it ${degreeWords(state.attack.after, true)}. Apply that result instead.`
                : state.attack.unchanged ? `${state.ability.name}: +${state.attack.value} AC doesn't change it — still ${degreeWords(state.attack.after)}.`
                    : `${state.ability.name}: +${state.attack.value} AC makes it ${degreeWords(state.attack.after)}. Apply its damage (if any) for that result.`;
        // (Follow-up audit C4, Nauseating Glyphs: then its glare "on any adjacent creature" — the attacker when it's beside it; with none beside it,
        // on itself; otherwise the GM targets the one, the card refusing any farther.)
        // (Astra's C4 review: every creature beside it, hidden ones too — one, its glare locked on it; several, the GM's pick, never itself; none,
        // on itself. A card that didn't post: the save said for the GM by hand. Hidden ones never named here.)
        const after = state.attack.what ? null : compile(await fromUuid(state.ability.uuid))?.afterUse;
        if (after?.resolution) {
            const beside = tokensAround(monster, 5, { hidden: true }).filter((token) => (token.document ?? token).id !== monster.id);
            const tokens = beside.length === 1 ? [beside[0]] : beside.length ? [] : [monster.object ?? monster];
            const item = await fromUuid(state.ability.uuid);
            // (Astra's C4 recheck: the card tagged with this attack and creature — one that posted and then threw is found, not said by hand.)
            const glareFor = `${state.attack.messageId}:${monster.id}`;
            const found = () => [...(game.messages?.values?.() ?? [])].find((each) => each.flags?.[MODULE_ID]?.card?.plan?.glareFor === glareFor) ?? null;
            const posted = found() ?? await postCard({ plan: { ...after, glareFor, ...(tokens.length ? { lockTargets: true } : {}) }, item, sourceActor: actor, sourceToken: monster, tokens, warning: tokens.length ? null : "Target the adjacent creature it glares at, then Use my targets." }).catch(() => null) ?? found();
            const shown = (token) => ((token.document ?? token).hidden ? "the creature beside it" : token.name);
            const check = after.resolution.check;
            if (!posted) result += ` Its glare's card didn't post: ${tokens.length ? shown(tokens[0]) : "the adjacent creature it glares at"} rolls a DC ${check.against.value} ${check.statistic === "will" ? "Will" : check.statistic} save by hand (${["failure", "criticalFailure"].map((degree) => (after.resolution.outcomes[degree]?.effects ?? []).map((effect) => `${effect.slug}${effect.value ? ` ${effect.value}` : ""}`).join(", ") || "nothing").join(" on a failure, ")} on a critical failure).`;
            else result += beside.length === 1 ? ` Its glare is on ${shown(beside[0])}.` : beside.length ? " Target the adjacent creature for its glare." : ` No creature beside it: the glare is on ${state.monster.name}.`;
        }
    } else if (state.kind === "misfortune") {
        const attack = game.messages.get(state.attack.messageId);
        if (!attack) throw new Error("The attack roll is gone.");
        await game.pf2e.Check.rerollFromMessage(attack, { keep: "lower" });
        result = `${state.ability.name}: the attack is rerolled, keeping the worse.`;
    } else if (state.kind === "flat") {
        if (state.attack.or && action === "keep") {
            // The attacker keeps the critical hit and takes the condition (Unbidden Thoughts, batch 58).
            const attacker = state.target ? await fromUuid(state.target.tokenUuid) : null;
            if (!attacker?.actor) throw new Error(`${state.target?.name ?? "The attacker"} isn't there any more.`);
            await attacker.actor.increaseCondition(state.attack.or.slug, { value: state.attack.or.value });
            result = `The critical hit stands; ${state.target.name} is ${state.attack.or.label}.`;
        } else if (state.attack.dc == null) {
            // No check (Collapse, Twist Fate): a normal hit; Collapse's conditions on the monster.
            // (Recheck 96, Twist Fate: its use checked at the queued Use and spent, verified — not Shell Game's resistance note or a choice.)
            if (paysUse("flat", state.attack)) {
                const used = await fromUuid(state.ability.uuid);
                stillOwned(used, state.ability.name, actor);
                const paid = timedSeconds(used) ? used : null;
                if (paid) await useLeft(paid, state.ability.name);
                if (paid && Number.isFinite(Number(paid.system?.frequency?.value))) await spendUse(paid, state.ability.name);
            }
            if (state.attack.collapse) for (const slug of ["immobilized", "off-guard"]) if (!actor.hasCondition?.(slug)) await actor.increaseCondition(slug);
            result = state.attack.text ?? `The critical hit becomes a normal hit; apply the attack's normal damage.${state.attack.collapse ? ` ${state.monster.name} is Immobilized and Off-Guard until it re-forms (an action).` : ""}`;
        } else {
            // (Recheck 72, Spellblock Ledger: the ability still there and not recharging, checked before the die — otherwise nothing rolled or spent.)
            const ability = state.attack.recharge ? await Promise.resolve(fromUuid(state.ability.uuid)).catch(() => null) : null;
            if (state.attack.recharge && (!ability || ability.actor?.uuid !== actor.uuid)) return settle(message, state, "declined", `${state.ability.name} isn't on ${state.monster.name} any more; nothing was rolled or spent.`);
            if (state.attack.recharge && rechargeWarning(actor, ability.name)) return settle(message, state, "declined", `${state.ability.name} is recharging; nothing was rolled or spent.`);
            // The flat check, rolled for all to see; a success turns the critical hit into a normal hit.
            // (Recheck 72: a hidden reactor's roll to the GMs only, its speaker unnamed.)
            const gmIds = (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id);
            const roll = await new Roll("1d20").evaluate();
            // (Recheck 73: read as the roll is posted.)
            const hiddenReactor = Boolean(monster?.hidden ?? monster?.document?.hidden);
            await roll.toMessage({ flavor: `${hiddenReactor ? "Flat check" : state.ability.name}: DC ${state.attack.dc} flat check`, speaker: hiddenReactor ? { alias: "GM" } : ChatMessage.getSpeaker({ actor, token: monster }), ...(hiddenReactor ? { whisper: gmIds, blind: true } : {}) }, hiddenReactor ? { rollMode: "blindroll", messageMode: "blind" } : {});
            // (Spellblock Ledger: its recharge, whatever the roll. Recheck 72: once the check is posted it stands — a recharge that can't be
            // recorded is reported for the GM to mark, never a reason to roll again; spent once.)
            let recharged = "";
            if (state.attack.recharge) {
                // (Recheck 73: its rounds rolled here, before anything is written — a failed write still tells the GM that number.)
                // (Recheck 74: the d4 inside the recovery too — if it can't be rolled, the GM rolls only it.)
                let rounds = null;
                let line = null;
                try {
                    rounds = Math.max(1, (await new Roll(state.attack.recharge).evaluate()).total);
                    line = await startRecharge({ actor, item: ability, formula: state.attack.recharge, rounds, tokenUuid: monster.uuid ?? null, encounter });
                } catch (error) {
                    console.warn(`${MODULE_ID} | recharge`, error);
                }
                recharged = line && rechargeWarning(actor, ability.name) ? ` ${line}`
                    : Number.isFinite(rounds) ? ` Its recharge (${rounds} rounds, rolled on ${state.attack.recharge}) couldn't be recorded — mark ${rounds} rounds by hand; the check above stands.`
                    : ` Its recharge couldn't be rolled — roll ${state.attack.recharge} rounds and mark it by hand; the check above stands.`;
            }
            result = (roll.total >= state.attack.dc ? `${roll.total}: ${state.attack.success ?? "success. The critical hit becomes a normal hit; apply the attack's normal damage."}` : `${roll.total}: ${state.attack.failure ?? "failure. The critical hit stands."}`) + recharged;
        }
        // A free action doesn't use the reaction.
        if (state.attack.free) return settle(message, state, "used", result);
    } else if (state.kind === "ferocity") {
        // (Batch 67: half its Hit Points, a number, or a roll; not wounded when it doesn't say so; a use of its frequency spent.)
        const rule = state.survive ?? { hp: 1, wounded: true };
        const max = Number(actor.system?.attributes?.hp?.max) || 1;
        const hp = rule.hp === "half" ? Math.floor(max / 2) : typeof rule.hp === "string" ? (await new Roll(rule.hp).evaluate()).total : Number(rule.hp) || 1;
        await actor.update({ "system.attributes.hp.value": Math.max(1, Math.min(max, hp)) });
        if (rule.wounded) await actor.increaseCondition("wounded");
        const item = await fromUuid(state.ability.uuid);
        const left = Number(item?.system?.frequency?.value);
        if (item && Number.isFinite(left)) await item.update({ "system.frequency.value": Math.max(0, left - 1) });
        // (PF2e may clear these itself as the Hit Points come back: an effect already gone isn't an error, batch 67.)
        for (const slug of ["unconscious", "dying"]) if (actor.hasCondition?.(slug)) await actor.decreaseCondition(slug, { forceRemove: true }).catch(() => null);
        if (actor.statuses?.has?.("dead")) await Promise.resolve(actor.toggleStatusEffect?.("dead", { active: false })).catch(() => null);
        const combatant = game.combat?.combatants.find((entry) => entry.tokenId === monster.id);
        if (combatant?.defeated) await combatant.update({ defeated: false });
        result = `${state.monster.name} stays at ${actor.system?.attributes?.hp?.value ?? 1} HP${rule.wounded ? `; wounded ${actor.getCondition?.("wounded")?.value ?? 1}` : ""}.`;
        if (state.free) return settle(message, state, "used", result);
    }
    await markUsed(actor, monster, state.ability?.name ?? null, encounter);
    return settle(message, state, "used", result);
}

// The monster's Strike at the offer's target (the GM's targets when it has none).
async function rollStrike(state, actor, slug) {
    const strike = actor.system.actions.find((entry) => entry.slug === slug);
    if (!strike) throw new Error(`${state.monster.name} has no such Strike.`);
    const target = state.target ? await fromUuid(state.target.tokenUuid).catch(() => null) : null;
    // (The trigger's own creature when the offer names one — never a selection in its place; an offer with none, the GM's target.)
    if (state.target && !target) throw new Error(`${state.target.name} isn't there any more; nothing was rolled.`);
    // (Recheck 2: the named creature, or the presser's one target — on this client's scene and targeted, or refused before rolling.)
    let aim = target;
    if (!state.target && state.chosenTargets) {
        // (Recheck 3: exactly one sent — counted before any is looked up.)
        if (state.chosenTargets.length !== 1) { const many = state.chosenTargets.length; delete state.chosenTargets; throw new Error(many ? "Target just one creature; nothing was rolled." : "Target a creature first; nothing was rolled."); }
        const chosen = (await Promise.all(state.chosenTargets.map((uuid) => fromUuid(uuid).catch(() => null)))).filter(Boolean);
        delete state.chosenTargets;
        if (chosen.length !== 1) throw new Error(chosen.length ? "Target just one creature; nothing was rolled." : "Target a creature first; nothing was rolled.");
        aim = chosen[0];
    } else if (!state.target) {
        delete state.chosenTargets;
        const own = [...game.user.targets].map((token) => token.document ?? token);
        if (own.length !== 1) throw new Error(own.length ? "Target just one creature; nothing was rolled." : "Target a creature first.");
        aim = own[0];
    }
    return aimedAt(aim, () => rollAimed(state, strike));
}
async function rollAimed(state, strike) {
    const modifiers = state.penalty ? [new game.pf2e.Modifier({ slug: "reaction-penalty", label: state.ability.name, modifier: -state.penalty, type: "untyped" })] : [];
    // Shift skips PF2e's roll dialog when the GM shows it by default.
    // (Batch 137, Punish Flight's "This Strike doesn't have Improved Grab": a roll option the Strike's rider cards skip.)
    const rolled = await strike.variants[0].roll({ event: new PointerEvent("click", { shiftKey: !!game.user.settings?.showCheckDialogs }), modifiers, ...(state.noGrab ? { options: [NO_GRAB] } : {}) });
    if (rolled === null || rolled === undefined) throw new Error("The Strike wasn't rolled (cancelled); the reaction isn't spent.");
    return `${state.monster.name} Strikes with ${strike.label}.`;
}

const settle = (message, state, status, result) => message.update({ content: offerHTML({ ...state, status, result }), [`flags.${MODULE_ID}.${FLAG}`]: { ...state, status, result } });

// "Reaction used" until the start of its next turn. name: the reaction (batch 301: one for that only, an Extra Reaction's, is spent first).
export async function markUsed(actor, token, name = null, encounter = undefined) {
    // (Recheck 65: the creature's own encounter when the caller knows it — not whichever one is in view.)
    const combat = encounter !== undefined ? encounter : game.combat?.started ? game.combat : null;
    const position = combat ? combat.turns.findIndex((entry) => entry.tokenId === token.id) : -1;
    const rounds = combat && position >= 0 ? reactionRounds(position, combat.turn) : 1;
    // (Batch 302: a creature with more than one a round — "Reaction used (2 of 3)".)
    const { total, left } = reactionCount(allowances(actor), [...usedNames(actor), name]);
    const count = total > 1 ? ` (${total - left} of ${total})` : "";
    await actor.createEmbeddedDocuments("Item", [{
        name: `Reaction used${count}`,
        type: "effect",
        img: "icons/svg/clockwork.svg",
        flags: { [MODULE_ID]: { reactionUsed: true, reactionFor: name } },
        system: {
            description: { value: total > 1 ? `<p>It has used ${total - left} of its ${total} reactions this round${name ? ` (this one on ${name})` : ""}; they come back at the start of its turn.</p>` : "<p>It has used its reaction; it gets it back at the start of its turn.</p>" },
            duration: { value: rounds, unit: "rounds", expiry: "turn-start", sustained: false },
            start: { value: game.time.worldTime, initiative: position >= 0 ? combat.turns[position].initiative ?? null : null },
            tokenIcon: { show: true },
            rules: []
        }
    }]);
}

// (Recheck 92) For the suite: an own Strike's reactions as the hook finds them, with a given plan, and a press of Use.
// (Recheck 93: the plan only for the scenario given — its offers and presses — then the compiler as it was.)
export const testing = {
    async withPlan(plan, scenario) {
        const before = compile;
        compile = () => plan;
        try {
            return await scenario({
                ownStrike: (context, scene, combat, token) => ownStrike({ flags: { pf2e: { origin: { uuid: "Strike" } } } }, context, scene, combat, token),
                press: (message) => use(message, "use"),
                // (Recheck 97) The other producers, as their hooks call them.
                onConditionGained, saveAnswers, defend, onDamaged
            });
        } finally { compile = before; }
    }
};
