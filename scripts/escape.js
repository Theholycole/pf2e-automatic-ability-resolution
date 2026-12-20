// Live play: an early end on Escaping (src/live/escape.js). On the active GM's client, a creature's successful Escape check ends the module's
// Effects whose Escape DC it beat (a snare's Speed penalty, an ammunition's slowed), with a line in the chat; and a misfortune for one roll goes
// after that roll, when PF2e's own "remove expired effects" setting doesn't remove it.

import { escapedItems, spentOnce } from "../src/live/escape.js";

const MODULE_ID = "pf2e-automatic-ability-resolution";
const escapeHTML = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);

export function setUpEscapes() {
    Hooks.on("createChatMessage", (message) => {
        if (game.users.activeGM?.id !== game.user.id) return;
        endEscaped(message).catch((error) => console.error(`${MODULE_ID} | ending on an Escape`, error));
    });
}

async function endEscaped(message) {
    const context = message.flags?.pf2e?.context;
    const actor = message.actor ?? (message.speaker?.actor ? game.actors.get(message.speaker.actor) : null);
    if (!context || !actor) return;
    const roll = message.rolls?.[0];
    const items = [...actor.items];
    let escaped = escapedItems(items, context, roll?.total ?? null, MODULE_ID);
    // (2026-12-20, Astra's full Ability review standards 2: one Escape gets out of one restraint. Effects grouped by what gave them — one
    // restraint's together —; more than one such source it could be: none ended, the GM asked which.)
    // (Recheck standards 2: grouped by the restraint id its card's application recorded; an older Effect by its recorded origin; one with
    // neither is its own group — never matched by name —, so two of those ask the GM.)
    const sourceOf = (id) => {
        const item = actor.items.get(id);
        const flags = item?.flags?.[MODULE_ID] ?? {};
        if (flags.escape?.restraint) return `restraint:${flags.escape.restraint}`;
        const origin = item?.system?.context?.origin ?? {};
        return origin.item ? `origin:${origin.item}` : `unknown:${id}`;
    };
    const groups = [...new Set(escaped.map(sourceOf))];
    if (groups.length > 1) {
        const gms = (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id);
        await Promise.resolve().then(() => ChatMessage.create({ whisper: gms, content: `<p><strong>${escapeHTML(actor.name)}</strong> escapes — but from which? ${escaped.map((id) => escapeHTML(actor.items.get(id)?.name ?? id)).join(", ")} all qualify. Nothing was ended: delete the one it escaped by hand.</p>` })).catch(() => null);
        escaped = [];
    }
    const kept = (roll?.dice ?? []).some((die) => (die.modifiers ?? []).some((modifier) => /^k[hl]/i.test(String(modifier))));
    // (PF2e removes a RollTwice Effect after its roll itself when its setting is on.)
    const spent = game.pf2e?.settings?.automation?.removeEffects ? [] : spentOnce(items, context, kept, MODULE_ID).filter((id) => !escaped.includes(id));
    const ids = [...escaped, ...spent].filter((id) => actor.items.has(id));
    if (!ids.length) return;
    const names = escaped.map((id) => actor.items.get(id)?.name).filter(Boolean);
    await actor.deleteEmbeddedDocuments("Item", ids);
    // (As private as the Escape roll was: a GM-only or blind roll's ending to the same people — Astra, 2026-12-20.)
    const whisper = Array.isArray(message.whisper) ? message.whisper : [...(message.whisper ?? [])];
    const audience = whisper.length ? { whisper, ...(message.blind ? { blind: true } : {}) } : {};
    if (names.length) await ChatMessage.create({ ...audience, speaker: ChatMessage.getSpeaker({ actor, token: message.token ?? undefined }), content: `<p><strong>${escapeHTML(actor.name)}</strong> escapes: ${names.map(escapeHTML).join(", ")} ${names.length === 1 ? "ends" : "end"}.</p>` });
}
