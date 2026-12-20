// Live play: recharging abilities (docs/live-play.md).
//
// - Apply on a card for an ability that recharges ("can't use it again for
//   1d4 rounds") rolls the recharge and puts a "Recharging: …" effect on the
//   monster, ending at the start of its turn that many rounds later. An
//   ability with no card starts its recharge when used from the sheet.
// - Using it again while it recharges still brings its card, with a warning.
// - Draconic Momentum: a critical hit with a Strike ends the recharge of the
//   abilities it names (active GM).

import { readRecharge } from "../src/compiler/inline.js";
import { momentumRecharges, rechargeEffect, rechargeKey, rechargeLine, warningLine } from "../src/live/recharge.js";
import { isActiveGM } from "./live.js";

const MODULE_ID = "pf2e-automatic-ability-resolution";

let compile = () => null;

export function setUpRecharge({ compileItem }) {
    compile = compileItem;
    Hooks.on("createChatMessage", (message) => {
        if (isActiveGM()) momentum(message).catch((error) => console.error(`${MODULE_ID} | Draconic Momentum`, error));
    });
}

// An ability's recharge formula ("1d4"), from its plan or its text; null when it has none.
export const rechargeFormula = (item, plan = compile(item)) => plan?.trigger?.recharge?.formula ?? readRecharge(item?.system?.description?.value ?? "") ?? null;

const recharging = (actor, name) => (actor?.itemTypes?.effect ?? []).filter((effect) => effect.flags?.[MODULE_ID]?.recharging?.key === rechargeKey(name));

// Ends the ability's recharge (batch 100, Hellish Revenge): whether one was running.
export async function endRecharge(actor, name) {
    const running = recharging(actor, name);
    if (running.length) await actor.deleteEmbeddedDocuments("Item", running.map((effect) => effect.id));
    return running.length > 0;
}

// The card's warning while the ability still recharges, or null.
export function rechargeWarning(actor, name) {
    // PF2e's live count (its stored expired flag is only as fresh as the last data preparation).
    const effect = recharging(actor, name).find((entry) => !(entry.remainingDuration?.expired ?? entry.isExpired));
    if (!effect) return null;
    const seconds = effect.remainingDuration?.remaining;
    return warningLine(name, Number.isFinite(seconds) ? Math.max(1, Math.ceil(seconds / 6)) : null);
}

// Rolls the recharge and starts it, replacing one still running. Returns the card's line.
// (Batch 262: shares, another ability's name that recharges with it — a reshaped Breath Weapon is its Breath Weapon too: the same rounds on both.)
export async function startRecharge({ actor, item, formula, tokenUuid = null, shares = null, rounds: given = null, encounter = undefined }) {
    // (Recheck 73: rounds already rolled by the caller, kept.)
    const rounds = Number.isFinite(given) ? given : Math.max(1, (await new Roll(formula).evaluate()).total);
    const other = shares ? actor.items.find((entry) => entry.name === shares && entry !== item) : null;
    const abilities = [item, ...(other ? [other] : [])];
    const old = abilities.flatMap((ability) => recharging(actor, ability.name));
    if (old.length) await actor.deleteEmbeddedDocuments("Item", old.map((effect) => effect.id));
    // Counted on the monster's own turns, whoever's turn the GM applies it on.
    // (Recheck 74: the creature's own encounter when the caller knows it.)
    const inCombat = encounter !== undefined ? (encounter?.started ? encounter : null) : game.combat?.started ? game.combat : null;
    // (Recheck 75: its own token's combatant first; the actor's only when that's unambiguous — two linked tokens of one actor each their own.)
    const entries = inCombat ? [...inCombat.combatants] : [];
    const byActor = entries.filter((entry) => entry.actor?.uuid === actor.uuid);
    const combatant = (tokenUuid && entries.find((entry) => entry.token?.uuid === tokenUuid)) || (byActor.length === 1 ? byActor[0] : null);
    await actor.createEmbeddedDocuments("Item", abilities.map((ability) => rechargeEffect(MODULE_ID, { ability: { name: ability.name, img: ability.img }, rounds, formula, time: { worldTime: game.time.worldTime, initiative: combatant?.initiative ?? null } })));
    return [rechargeLine(item.name, rounds, formula), ...(other ? [`${other.name} recharges with it.`] : [])].join(" ");
}

// A GM-only note, for an ability with no card.
export const noteToGM = (actor, token, lines) => ChatMessage.create({ content: lines.map((line) => `<p>${line}</p>`).join(""), speaker: ChatMessage.getSpeaker({ actor, token: token ?? undefined }), whisper: ChatMessage.getWhisperRecipients("GM").map((user) => user.id) });

// Draconic Momentum: "recharges their Poison Breath whenever they score a critical hit with a Strike."
async function momentum(message) {
    const context = message.flags?.pf2e?.context;
    if (context?.type !== "attack-roll" || context.outcome !== "criticalSuccess") return;
    const actor = message.actor;
    if (actor?.type !== "npc" || !["melee", "weapon"].includes(message.item?.type)) return;
    const effects = actor.itemTypes.effect.filter((effect) => effect.flags?.[MODULE_ID]?.recharging);
    if (!effects.length) return;
    for (const item of actor.itemTypes.action) {
        const plan = compile(item);
        if (plan?.builtin !== "momentum") continue;
        const ended = new Set(momentumRecharges(effects.map((effect) => effect.flags[MODULE_ID].recharging), plan.recharges));
        const gone = effects.filter((effect) => ended.has(effect.flags[MODULE_ID].recharging));
        if (!gone.length) continue;
        await actor.deleteEmbeddedDocuments("Item", gone.map((effect) => effect.id));
        await noteToGM(actor, message.token, [`<strong>${item.name}</strong>: the critical hit recharges ${gone.map((effect) => effect.flags[MODULE_ID].recharging.ability).join(" and ")}.`]);
    }
}
