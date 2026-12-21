import { cardHTML } from "../src/live/card.js";
import { serially } from "./serial.js";

const ID = "pf2e-automatic-ability-resolution";
const warn = text => { ui.notifications.warn(text); return null; };
const escape = text => String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const doc = token => token?.document ?? token;
const level = actor => actor.level ?? actor.system.details.level.value;
const rangeOf = (spec, actor) => spec.kind === "potion" ? actor.system.attributes.reach?.base ?? 5 : spec.range;
const check = (name, label) => '<label><input type="checkbox" name="' + name + '">' + escape(label) + '</label>';
const number = (name, label) => '<label>' + escape(label) + '<input type="number" name="' + name + '" min="0" step="1" required></label>';
const active = effect => !effect.isExpired && !effect.system?.expired && !effect.remainingDuration?.expired;
const isRecharging = (actor, name) => actor.itemTypes.effect.some(e => active(e) && e.flags?.[ID]?.recharging?.ability === name);
const cards = () => [...game.messages.values()].map(m => m.flags?.[ID]?.card).filter(s => s?.plan?.objectAction);
const inhabiting = s => s?.plan?.objectAction?.kind === "inhabit" && !s.exited &&
    (s.status !== "applied" || s.noSave || ["failure", "criticalFailure"].includes(s.targets[0]?.degree));

// PF2e's use-action can already have deducted the daily use by the time
// the message arrives. Never decrement the sheet a second time.
function priorUse(actor, item, spec) {
    const prior = cards().filter(s => s.source.actorUuid === actor.uuid && s.plan.objectAction.kind === spec.kind);
    if (spec.kind === "water" && prior.some(s => s.plan.objectAction.day === Math.floor(game.time.worldTime / 86400)))
        return "Corrupt Water has already been used this world day.";
    if (spec.kind === "inhabit") {
        if (prior.some(inhabiting)) return "Finish the existing possession or its bearer save first.";
        if (isRecharging(actor, item.name)) return "Inhabit Object is still recharging.";
    }
    return null;
}

function prompt(item, plan, bearer) {
    const spec = plan.objectAction;
    const actor = item.actor;
    const range = rangeOf(spec, actor);
    const text = {
        water: "This is today's use. The liquid is outside a creature's body and within " + spec.volume + " cubic feet.",
        potion: "The bee has no stored potions and this is a potion within reach.",
        inhabit: "The object is Large or smaller. The animated object will be level " + (level(actor) - spec.below) + " or lower.",
        twist: "The wielder hit the purrodaemon with this piercing weapon.",
        wood: "This metal object damaged the ta'apundo and is not cold iron."
    }[spec.kind];
    const preview = spec.kind === "wood" ? "Thrown weapons, ammunition and unattended objects transform automatically. Dispel Magic ends the change." : "";
    const content = [
        "<p>" + (bearer ? "Bearer — " + escape(bearer.name) : "Unattended object. No bearer save.") + "</p>",
        "<label>Object or liquid and location<input type='text' name='subject' maxlength='120' required></label>",
        !bearer && range != null ? number("distance", "Distance on this Level in feet (up to " + range + ")") : "",
        spec.kind === "twist" ? number("count", "Weapons already sheathed") : "",
        preview ? "<p>" + escape(preview + " " + plan.resolution.outcomes.failure.manualInstructions[0]) + "</p>" : "",
        bearer && spec.kind === "wood" ? check("thrown", "The object was thrown or was ammunition") : "",
        check("confirmed", text),
        bearer && spec.optional ? check("declined", "The bearer declines the save") : "",
        "<p>Inventory, object placement and item changes stay with the GM.</p>"
    ].join("");
    return foundry.applications.api.DialogV2.prompt({
        window: { title: item.name }, content, rejectClose: false,
        ok: { label: "Confirm object", callback: (_, button) => {
            const fields = button.form.elements;
            return { subject: fields.subject.value.trim(), confirmed: fields.confirmed.checked,
                thrown: Boolean(fields.thrown?.checked), declined: Boolean(fields.declined?.checked), count: fields.count?.valueAsNumber,
                distance: fields.distance?.valueAsNumber };
        } }
    });
}

export function playObject({ item, plan, source, targets, refusal, post }) {
    const from = doc(source);
    const bearer = doc(targets[0]);
    const actor = item.actor;
    const victim = bearer?.actor?.uuid;
    const spec = plan.objectAction;
    if (!from?.uuid || from.actor?.uuid !== actor.uuid) return warn("Use this ability from its own token.");
    if (targets.length > 1 || (spec.kind === "twist" && !bearer)) return warn("Target one bearer. For an unattended object, clear targets unless a wielder is required.");
    const validate = (a, b) => {
        if (!a || a.actor?.uuid !== actor.uuid || (bearer && (!b || b.actor?.uuid !== victim)))
            return "The source or bearer changed. Choose again.";
        if (b && (a.parent?.id !== b.parent?.id || !b.actor)) return "The bearer must be on the source's scene.";
        const rule = { count: 1, within: rangeOf(spec, actor) };
        return (b && refusal({ recipient: rule }, item.name, a, [b])) || priorUse(actor, item, spec);
    };
    return serially("object:" + actor.uuid, async () => {
        const reason = validate(from, bearer);
        if (reason) return warn(reason);
        const reply = await prompt(item, plan, bearer);
        if (!reply) return null;
        if (!reply.confirmed || !reply.subject?.trim()) return warn("Identify the object and confirm the requirements.");
        const [a, b] = await Promise.all([fromUuid(from.uuid), bearer && fromUuid(bearer.uuid)]);
        const changed = validate(a, b);
        if (changed) return warn(changed);
        const range = rangeOf(spec, actor);
        if (!b && range != null && (!Number.isFinite(reply.distance) || reply.distance < 0 || reply.distance > range))
            return warn("The object must be within " + range + " feet on this Level.");
        if (spec.kind === "twist" && (!Number.isInteger(reply.count) || reply.count < 0 || reply.count >= spec.limit))
            return warn("Twist the Blade requires fewer than " + spec.limit + " sheathed weapons.");
        const detail = spec.kind === "water" ? " Only liquid magic or alchemical items below level " + level(actor) + " can be destroyed."
            : spec.kind === "inhabit" ? " Animated object level at most " + (level(actor) - spec.below) + "." : "";
        const warning = reply.subject.slice(0, 120) + "." + detail + " The GM handles all object changes.";
        const next = { ...plan, objectAction: { ...spec, day: Math.floor(game.time.worldTime / 86400) } };
        let message;
        const thrown = spec.kind === "wood" && reply.thrown;
        if (b && !thrown && !(spec.optional && reply.declined)) {
            message = await post({ item, plan: next, sourceActor: actor, sourceToken: a, tokens: [b], gmOnly: true, warning });
        } else {
            // An unattended object never gets a synthetic creature, a save
            // or an Apply step. Retain the same card identity for the exit.
            const state = { kind: "object", noSave: true, status: "applied", gmOnly: true, warning,
                source: { tokenUuid: a.uuid, actorUuid: actor.uuid, name: a.name },
                ability: { uuid: item.uuid, name: item.name }, targets: [], plan: next,
                results: [thrown ? "Thrown weapon or ammunition." : b ? "Bearer declined." : "Unattended.", ...plan.resolution.outcomes.failure.manualInstructions] };
            message = await ChatMessage.create({ speaker: { alias: "GM" }, whisper: ChatMessage.getWhisperRecipients("GM").map(u => u.id),
                content: cardHTML(state), flags: { [ID]: { card: state } } });
        }
        if (!message?.id) return warn("The object card was not posted. Check the sheet's remaining uses before trying again.");
        return message;
    });
}

// Keep a new activation behind the exit claim until its timer has landed.
export function exitObject(message, state, encounter, recharge) {
    return serially("object:" + state.source.actorUuid, () => finishExit(message, state, encounter, recharge));
}

async function finishExit(message, state, encounter, recharge) {
    if (state.status !== "applied" || !inhabiting(state)) throw new Error("No active possession on this card.");
    const ok = await foundry.applications.api.DialogV2.confirm({ window: { title: "End possession" },
        content: "<p>Has the ghost left or the object been destroyed? Place the ghost in the object's square.</p>", rejectClose: false });
    if (!ok) throw new Error("Possession continues.");
    const item = await fromUuid(state.ability.uuid);
    const token = await fromUuid(state.source.tokenUuid);
    if (!item?.actor || item.actor.uuid !== state.source.actorUuid || token?.actor?.uuid !== state.source.actorUuid)
        throw new Error("Restore the original ghost token and action before ending possession.");
    const formula = state.plan.objectAction.recharge;
    const rounds = (await new Roll(formula).evaluate()).total;
    if (game.messages.get(message.id)?.getFlag(ID, "card")?.exited !== undefined) throw new Error("This exit was already recorded.");
    const next = { ...state, exited: rounds, results: [...state.results, "Place the ghost in the object's square. Recharge in " + rounds + " rounds."] };
    try { await message.update({ content: cardHTML(next), ["flags." + ID + ".card"]: next }); } catch { /* Read back before creating the timer. */ }
    if (game.messages.get(message.id)?.getFlag(ID, "card")?.exited !== rounds) throw new Error("The exit was not saved. No recharge started.");
    try { await recharge({ actor: item.actor, item, formula, rounds, tokenUuid: token.uuid, encounter: encounter(token) }); } catch { /* Verify below. */ }
    if (!isRecharging(item.actor, item.name)) warn("The exit stands. Mark " + rounds + " rounds of recharge by hand.");
    return null;
}
