import { withPoison } from "../src/compiler/exposure.js";
import { cardHTML } from "../src/live/card.js";
import { serially } from "./serial.js";

const ID = "pf2e-automatic-ability-resolution";
const warn = text => { ui.notifications.warn(text); return null; };
const safe = value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const active = effect => !effect.isExpired && !effect.system?.expired && !effect.remainingDuration?.expired;
const bleeding = actor => actor?.itemTypes?.condition?.some(c => c.slug === "persistent-damage" && c.active !== false && c.system?.persistent?.damageType === "bleed");
const poisons = actor => [...actor.items].filter(i => i.type === "consumable" && i.system.category === "poison" && i.system.quantity > 0);
const attempts = new Map();

async function chooseDose(item, plan) {
    const choices = poisons(item.actor);
    if (!choices.length) return warn("No owned dose of poison is available.");
    const picked = await foundry.applications.api.DialogV2.wait({
        window: { title: item.name },
        content: "<p>Choose one poison. Posting the Reflex card spends one dose, even if the creature saves.</p>",
        buttons: choices.map((p, i) => ({ action: String(i), label: safe(p.name) + " (" + p.system.quantity + ")" })),
        rejectClose: false
    });
    const selected = choices.find((_, i) => String(i) === picked);
    if (!selected) return null;
    const dose = poisons(item.actor).find(p => p.uuid === selected.uuid);
    if (!dose) return warn("The chosen dose is no longer available.");
    const next = withPoison(plan, dose);
    if (!next) return warn("The poison's saving throw or stages could not be read. Resolve it by hand. No dose spent.");
    return { dose, next };
}

async function spend(dose, actor) {
    if (!poisons(actor).includes(dose)) return warn("Splash Poison was posted, but its dose changed. Check inventory by hand.");
    const before = dose.system.quantity;
    try {
        if (before === 1) await dose.delete();
        else await dose.update({ "system.quantity": before - 1 });
    } catch { /* A late error may still have spent the dose. */ }
    const left = [...actor.items].find(i => i.uuid === dose.uuid)?.system.quantity ?? 0;
    if (left !== before - 1) warn("Splash Poison was posted. Check the inventory and deduct one dose if still owed. Do not post again.");
}

export function devotionHeld(source, target) {
    const abilities = [...source.items].filter(i => i.type === "action" && ["Infectious Devotion", "Focus Spores"].includes(i.name));
    return (target.itemTypes?.effect ?? []).some(effect => {
        const mark = effect.flags?.[ID]?.timedCondition;
        return active(effect) && mark?.slug === "stupefied" && mark.sourceActorUuid === source.uuid &&
            abilities.some(i => i.uuid && i.uuid === mark.ability);
    });
}

function focused(plan, actor, target) {
    const resolution = structuredClone(plan.resolution);
    if (devotionHeld(actor, target)) {
        resolution.kind = "check";
        resolution.check = { roll: "automatic", statistic: "automatic" };
        const none = { damage: { mode: "none", multiplier: 0, sourceComponentIds: [] }, effects: [] };
        const control = { kind: "condition", slug: "controlled", value: null,
            duration: { mode: "fixed", value: 1, unit: "rounds", expiry: "turn-start", anchor: "source-turn" } };
        resolution.outcomes = { success: { ...none, effects: [control] }, criticalSuccess: none, failure: none, criticalFailure: none };
        return { ...plan, resolution, notes: ["Already stupefied by this sporescout's Infectious Devotion. Controlled until the start of its next turn."] };
    }
    const traits = new Set(target.traits ?? target.system?.traits?.value ?? []);
    if (traits.has("plant") || traits.has("fungus")) resolution.check.bonus = { value: -plan.plantPenalty, type: "circumstance" };
    return { ...plan, resolution };
}

// Keep the chosen token through the GM prompt. Only successful posts spend
// inventory or a round's use. A second use queues behind the entire decision.
export function playExposure({ item, plan, source, targets, confirm, refusal, encounter, post, uses }) {
    const actor = item.actor;
    const first = [...(targets ?? [])][0];
    const target = first?.document ?? first;
    const identity = target?.actor?.uuid;
    const sourceId = source?.document?.uuid ?? source?.uuid;
    const key = actor.uuid + ":" + plan.exposure;
    const round = () => {
        const combat = encounter(source);
        return combat ? { key, combatId: combat.id, round: combat.round } : null;
    };
    const count = round();
    return serially(key, async () => {
        const reason = refusal(plan, item.name, source, targets);
        if (reason) return warn(reason);
        const splash = plan.exposure === "splash";
        if (splash && !bleeding(target.actor)) return warn("Splash Poison requires active persistent bleed damage.");
        if (!splash && count && (uses(key, { id: count.combatId, round: count.round }) ||
            attempts.get(key + ":" + count.combatId) === count.round)) return warn("Focus Spores was already used this round.");
        const choice = splash ? await chooseDose(item, plan) : null;
        if (splash ? !choice : !await confirm(item, source, plan)) return null;
        const [from, to] = await Promise.all([fromUuid(sourceId), fromUuid(target.uuid)]);
        if (!from || from.actor?.uuid !== actor.uuid || !to || to.actor?.uuid !== identity || refusal(plan, item.name, from, [to]))
            return warn("The source or target changed or moved out of range. Choose again.");
        if (splash && !bleeding(to.actor)) return warn("The creature is no longer bleeding. No dose spent.");
        if (splash && !poisons(actor).includes(choice.dose)) return warn("The chosen dose is no longer available.");
        if (!splash && JSON.stringify(count) !== JSON.stringify(round())) return warn("The round changed. Use Focus Spores again.");
        const next = splash ? choice.next : { ...focused(plan, actor, to.actor), useCount: count };
        const card = await post({ item, plan: next, sourceActor: actor, sourceToken: from, tokens: [to] });
        if (!card?.id) return warn("The exposure card could not be posted. Nothing was spent.");
        if (splash) await spend(choice.dose, actor);
        else if (count) attempts.set(key + ":" + count.combatId, count.round);
        return card;
    });
}

// Only a GM can tell whether Choking Death actually caused a death and
// whether this was the first one. Never revive from a generic HP update.
export async function plagueReturn(message, state, id) {
    if (state?.plan?.exposure !== "plague" || state.status !== "applied" || state.plagueReturn) throw new Error("This outbreak cannot return its source again.");
    const row = state.targets.find(t => t.id === id && ["failure", "criticalFailure"].includes(t.degree));
    if (!row) throw new Error("Choose a creature that contracted this disease.");
    const check = async () => {
        const dead = await fromUuid(row.tokenUuid);
        const source = await fromUuid(state.source.tokenUuid);
        if (!dead?.actor || dead.actor.uuid !== row.actorUuid || !dead.actor.isDead) throw new Error("That creature is not confirmed dead.");
        if (!source?.actor || source.actor.uuid !== state.source.actorUuid || source.actor.system.attributes.hp.value !== 0)
            throw new Error("The original source must still be at 0 HP.");
        return source.actor;
    };
    await check();
    const ok = await foundry.applications.api.DialogV2.confirm({ window: { title: "Cloud of Plague" },
        content: "<p>Was " + safe(row.name) + " the first creature to die from this outbreak of Choking Death? Confirm only if the disease caused this death and the outbreak was never cured. Restore the source to full HP?</p>" });
    if (!ok) throw new Error("No return confirmed.");
    await check();
    const next = { ...state, plagueReturn: id, results: [...state.results, "First death confirmed. Place the source at the corpse and verify full HP and the dead marker."] };
    await message.update({ content: cardHTML(next), ["flags." + ID + ".card"]: next }).catch(() => null);
    if ((game.messages.get(message.id) ?? message).getFlag(ID, "card")?.plagueReturn !== id) throw new Error("Cannot record the return. No HP changed.");
    const actor = await check();
    const max = actor.system.attributes.hp.max;
    try { await actor.update({ "system.attributes.hp.value": max }); } catch { /* Check the actual HP. */ }
    if (actor.system.attributes.hp.value !== max) return warn("Return confirmed. Restore full HP by hand.");
    if (actor.statuses?.has("dead")) await actor.toggleStatusEffect("dead", { active: false, overlay: true });
    return null;
}
