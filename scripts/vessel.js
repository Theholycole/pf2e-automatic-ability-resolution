import { distanceFeet } from "../../pf2e-resolution-core/src/model/grid.js";
import { sizeIndex } from "../src/live/activity.js";
import { degreeFrom } from "../src/live/card.js";
import { box, gridOf } from "./auras.js";

const doc = token => token?.document ?? token;
const size = actor => sizeIndex(actor?.system?.traits?.size?.value ?? actor?.size);
const escape = value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const warn = text => { ui.notifications.warn(text); return null; };
const lore = pilot => pilot?.getStatistic?.("sailing-lore")?.dc?.value ?? pilot?.skills?.["sailing-lore"]?.dc?.value;
const number = value => Number.isSafeInteger(value) && value > 0;

// The vehicle's pilotingCheck describes operating the ship. It isn't the
// pilot's defense. Only the base DC is reduced for a smaller vessel.
export function vesselDC(plan, source, vessel, pilotDC = null) {
    const limit = plan.limit === "self" ? size(source) : sizeIndex(plan.limit);
    const actual = size(vessel);
    if (actual < 0 || limit < 0 || actual > limit || (pilotDC !== null && !number(pilotDC))) return null;
    const adjusted = plan.base - plan.step * (limit - actual);
    return { adjusted, value: Math.max(adjusted, pilotDC ?? adjusted) };
}

function inspect(plan, source, vessel, sameLevel) {
    if (!source?.parent?.grid || !vessel?.parent || (source.parent.uuid ?? source.parent.id) !== (vessel.parent.uuid ?? vessel.parent.id) || !sameLevel(source, vessel))
        return "Place the attacker and vessel on the same scene and Level.";
    if (vessel.actor?.type !== "vehicle") return "Target an aquatic vehicle.";
    const speed = String(vessel.actor.system?.details?.speed ?? "").trim();
    const water = /\bswim\b/i.test(speed) || vessel.actor.traits?.has?.("aquatic") || vessel.actor.system?.traits?.value?.includes("aquatic");
    // Some ships only list rowing (Atakebune), while sand craft also use
    // Sailing Lore. Ask the GM for ambiguous craft, never infer a pilot DC.
    const sailing = /\bSailing Lore\b/i.test(vessel.actor.system?.details?.pilotingCheck ?? "");
    if (!water && speed && (!sailing || /\bfly\b/i.test(speed))) return "The targeted vehicle has no swim Speed or aquatic trait.";
    const grid = gridOf(source.parent);
    if (!(grid.size > 0 && grid.gridFeet > 0)) return "The scene has no usable grid.";
    const distance = distanceFeet(box(source, grid.size), box(vessel, grid.size), grid);
    if (!Number.isFinite(distance) || distance > 5 || (!distance && !plan.aboard))
        return plan.aboard ? "It must be on or adjacent to the vessel." : "It must be adjacent to the vessel.";
    const dc = vesselDC(plan, source.actor, vessel.actor);
    if (!dc) return plan.aboard ? "Choose a vessel of Medium size or smaller." : "Check both sizes. The vessel cannot be larger than the attacker.";
    return { adjusted: dc.adjusted, water: Boolean(water) };
}

async function prompt(item, plan, vessel, pilot, info) {
    const Dialog = globalThis.foundry?.applications?.api?.DialogV2;
    if (!Dialog?.prompt) return warn("The Capsize dialog is unavailable. Resolve the check by hand.");
    const attack = plan.traits.includes("attack");
    const pilotDC = lore(pilot?.actor);
    const result = await Dialog.prompt({
        window: { title: item.name },
        content: [
            '<p>' + escape(vessel.name) + ' — base DC ' + plan.base + ', adjusted for size to ' + info.adjusted + '. Use the higher of this and the pilot’s Sailing Lore DC.</p>',
            !info.water ? '<label><input type="checkbox" name="aquatic"> This vehicle is aquatic</label>' : '',
            '<label>Pilot’s Sailing Lore DC' + (pilot ? ' (' + escape(pilot.name) + ')' : '') +
                '<input type="number" name="pilotDC" min="1" step="1" value="' + (number(pilotDC) ? pilotDC : '') + '"></label>',
            !pilot ? '<label><input type="checkbox" name="unpiloted"> There is no pilot</label>' : '',
            attack ? '<label>Attack this turn<select name="attackNumber"><option value="1">First</option><option value="2">Second</option><option value="3">Third or later</option></select></label>' : ''
        ].join(""),
        ok: { label: "Roll Athletics", callback: (_, button) => {
            const fields = button.form.elements;
            return { aquatic: !!fields.aquatic?.checked, unpiloted: !!fields.unpiloted?.checked,
                pilotDC: fields.pilotDC.value.trim(), attackNumber: Number(fields.attackNumber?.value ?? 1) };
        } },
        rejectClose: false
    });
    if (!result) return null;
    if (!info.water && !result.aquatic) return warn("Confirm the vessel is aquatic first.");
    if (result.unpiloted ? pilot || result.pilotDC : !number(Number(result.pilotDC)))
        return warn("Enter a pilot’s Sailing Lore DC or choose an unpiloted vessel.");
    return { pilotDC: result.unpiloted ? null : Number(result.pilotDC), attackNumber: result.attackNumber, suggested: pilotDC };
}

export async function playCapsize(item, plan, sourceToken, targets, sameLevel) {
    if (!game.user.isGM) return;
    const source = doc(sourceToken);
    const tokens = targets.map(doc);
    const vessels = tokens.filter(t => t.actor?.type === "vehicle");
    const pilot = tokens.find(t => t !== vessels[0]);
    if (vessels.length !== 1 || tokens.length > 2 || (pilot && (!pilot.actor?.isOfType?.("creature") || pilot.actor.uuid === item.actor.uuid)))
        return warn("Target one aquatic vehicle. Optionally also target its pilot to fill in Sailing Lore.");
    const [vessel] = vessels;
    if (!source?.actor || source.actor.uuid !== item.actor.uuid) return warn("Use the attacker's own token for Capsize.");
    if (pilot && pilot.parent?.uuid !== vessel.parent?.uuid) return warn("Choose a pilot on the vessel's scene.");
    const info = inspect(plan, source, vessel, sameLevel);
    if (typeof info === "string") return warn(info);
    const ids = [source, vessel, pilot].filter(Boolean).map(t => [t.uuid, t.actor.uuid]);
    const choice = await prompt(item, plan, vessel, pilot, info);
    if (!choice) return;
    const current = await Promise.all(ids.map(async ([uuid]) => fromUuid(uuid))).catch(() => []);
    if (current.length !== ids.length) return warn("The Capsize tokens could not be checked. Try again.");
    if (current.some((t, i) => !t?.actor || t.actor.uuid !== ids[i][1])) return warn("A Capsize token disappeared or changed creature. Choose again.");
    const [attacker, boat, driver] = current;
    const fresh = inspect(plan, attacker, boat, sameLevel);
    if (typeof fresh === "string") return warn(fresh);
    if (fresh.adjusted !== info.adjusted || fresh.water !== info.water || lore(driver?.actor) !== choice.suggested)
        return warn("The vessel or pilot changed. Check the DC again.");
    const dc = vesselDC(plan, attacker.actor, boat.actor, choice.pilotDC);
    const athletics = attacker.actor.getStatistic("athletics");
    if (!athletics?.roll) return warn("No Athletics statistic. Resolve Capsize by hand.");
    const roll = await athletics.roll({
        item, token: attacker, action: "capsize", traits: plan.traits, skipDialog: true,
        ...(plan.traits.includes("attack") ? { attackNumber: choice.attackNumber } : {}),
        dc: { value: dc.value, label: item.name }, messageMode: "gm", rollMode: "gmroll"
    });
    if (!Number.isFinite(roll?.total)) return;
    const degree = roll.options?.degreeOfSuccess;
    const success = Number.isInteger(degree) ? degree >= 2 : ["success", "criticalSuccess"].includes(degreeFrom(roll.total, roll.dice?.[0]?.total, dc.value));
    const text = item.name + " against " + boat.name + " (DC " + dc.value + "). " +
        (success ? "The vessel capsizes. Update its position and occupants by hand." : "The vessel remains upright.");
    const whisper = ChatMessage.getWhisperRecipients("GM").map(u => u.id);
    if (whisper.length) {
        try {
            if (await ChatMessage.create({ whisper, speaker: { alias: "GM" }, content: escape(text) })) return;
        } catch { /* A failed notice must not repeat the check. */ }
    }
    warn(text);
}
