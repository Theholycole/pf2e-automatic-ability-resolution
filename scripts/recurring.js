// Live play: a new save at a creature's turns (src/live/recurring.js). On the active GM's client, at the end (or start) of the turn of a creature
// that has one of this module's Effects flagged saveEnds — a condition's granting Effect, a note Effect, or the Effect that keeps an escalating
// condition's saves — a save card for it: a gate first when the save has one (the GM's yes or no), then a button its owner or the GM rolls
// with. The roll's degree does the rest: ends it (and what it also ends), steps the condition's value, takes a round off, or lowers the DC.

import { degreeResult, recurringCardHTML, turnStep } from "../src/live/recurring.js";
import { isActiveGM } from "./live.js";
import { switchesOn, switchWords } from "./sheet-switch.js";

const MODULE_ID = "pf2e-automatic-ability-resolution";
const FLAG = "recurring";
const PREFIX = "aar-recurring:";
const escapeHTML = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
const DEGREE_WORDS = { criticalSuccess: "critical success", success: "success", failure: "failure", criticalFailure: "critical failure" };

export function setUpRecurring() {
    Hooks.on("pf2e.endTurn", (combatant) => {
        if (isActiveGM()) atTurn(combatant, "end").catch((error) => console.error(`${MODULE_ID} | end-of-turn save`, error));
    });
    Hooks.on("pf2e.startTurn", (combatant) => {
        if (isActiveGM()) atTurn(combatant, "start").catch((error) => console.error(`${MODULE_ID} | start-of-turn save`, error));
        if (isActiveGM()) delayedAt(combatant).catch((error) => console.error(`${MODULE_ID} | a delayed save`, error));
    });
    Hooks.on("createChatMessage", (message) => {
        if (isActiveGM()) rolled(message).catch((error) => console.error(`${MODULE_ID} | a repeated save's roll`, error));
    });
    Hooks.on("renderChatMessageHTML", (message, html) => wire(message, html));
    for (const element of document.querySelectorAll("[data-message-id]")) {
        const message = game.messages.get(element.dataset.messageId);
        if (message?.flags?.[MODULE_ID]?.[FLAG]) wire(message, element);
    }
}

// --- At its turns -----------------------------------------------------------------

async function atTurn(combatant, timing) {
    const actor = combatant.actor;
    if (!actor || actor.isDead) return;
    const token = combatant.token ?? null;
    for (const effect of [...actor.itemTypes.effect]) {
        const flag = effect.flags?.[MODULE_ID]?.saveEnds;
        if (!flag || (flag.timing ?? "end") !== timing) continue;
        // (An escalating condition gone by other means: its saves with it.)
        if (flag.condition && !trackedCondition(actor, flag)) {
            await effect.delete();
            continue;
        }
        const step = turnStep(flag);
        await effect.update({ [`flags.${MODULE_ID}.saveEnds`]: step.next });
        if (step.skip) continue;
        if (step.expire) {
            await endIt(actor, effect, flag, `${token?.name ?? actor.name}'s ${flag.what} ends: its time is up.`, token);
            continue;
        }
        // (Standards 3: a GM-hidden creature's save card is the GMs' and its owners'; the turn it's for kept, so an old card can't end a later turn's.)
        const secret = hiddenToken(token);
        const state = { kind: "recurring", actorUuid: actor.uuid, tokenUuid: token?.uuid ?? null, effectId: effect.id, name: token?.name ?? actor.name, ability: effect.flags?.[MODULE_ID]?.ability ?? effect.name, what: flag.what ?? effect.name, save: flag.save, dc: flag.dc, gate: flag.gate ?? null, status: flag.gate ? "gate" : "open", turn: { round: game.combat?.round ?? null, turn: game.combat?.turn ?? null, timing }, ...(secret ? { secret: true } : {}) };
        const card = await ChatMessage.create({ content: recurringCardHTML(state), speaker: secret ? { alias: "GM" } : ChatMessage.getSpeaker({ actor, token: token ?? undefined }), ...(secret ? { whisper: audienceOf(actor) } : {}), flags: { [MODULE_ID]: { [FLAG]: state } } });
        if (card?.id) await effect.update({ [`flags.${MODULE_ID}.saveEnds.lastCard`]: card.id }).catch(() => null);
    }
}

// (2026-12-20, Astra's save-card audit: "At the beginning of the linnorm's next turn, each creature that failed … must succeed at a Fortitude
// save or become drained 1" — a note Effect flagged delayedSave on each creature that failed; at the start of its source's next turn, one save
// card each (a GM's yes first when the text named another save), the condition by its degree, then the note gone. Its card id kept on the
// Effect, so a reload or a second start of turn doesn't post another.)
async function delayedAt(combatant) {
    const source = combatant.actor;
    const combat = combatant.parent ?? game.combat;
    if (!source || !combat) return;
    for (const other of combat.combatants ?? []) {
        const actor = other.actor;
        if (!actor) continue;
        for (const effect of [...(actor.itemTypes?.effect ?? [])]) {
            const flag = effect.flags?.[MODULE_ID]?.delayedSave;
            if (!flag || flag.source !== source.uuid) continue;
            // (First review: a claim of its own, read back; a card already made for that claim — its id write lost — found, not made again.)
            if (flag.lastCard && !String(flag.lastCard).startsWith("claim:")) continue;
            const existing = flag.lastCard ? [...(game.messages?.contents ?? game.messages?.values?.() ?? [])].find((message) => message.flags?.[MODULE_ID]?.[FLAG]?.claim === flag.lastCard) : null;
            if (existing) { await effect.update({ [`flags.${MODULE_ID}.delayedSave.lastCard`]: existing.id }).catch(() => null); continue; }
            const claim = `claim:${globalThis.foundry?.utils?.randomID?.() ?? Math.random().toString(36).slice(2)}`;
            await Promise.resolve(effect.update({ [`flags.${MODULE_ID}.delayedSave.lastCard`]: claim })).catch(() => null);
            if (actor.items?.get?.(effect.id)?.flags?.[MODULE_ID]?.delayedSave?.lastCard !== claim) continue;
            const token = other.token ?? null;
            const secret = hiddenToken(token);
            const state = { kind: "recurring", delayed: true, claim, actorUuid: actor.uuid, tokenUuid: token?.uuid ?? null, effectId: effect.id, name: token?.name ?? actor.name, ability: effect.flags?.[MODULE_ID]?.ability ?? effect.name, what: flag.what ?? effect.name, save: flag.save, dc: flag.dc, gate: flag.gate ?? null, status: flag.gate ? "gate" : "open", ...(flag.traits?.length ? { traits: flag.traits } : {}), ...(secret ? { secret: true } : {}) };
            let card = null;
            try { card = await ChatMessage.create({ content: recurringCardHTML(state), speaker: secret ? { alias: "GM" } : ChatMessage.getSpeaker({ actor, token: token ?? undefined }), ...(secret ? { whisper: audienceOf(actor) } : {}), flags: { [MODULE_ID]: { [FLAG]: state } } }); }
            catch (error) { console.warn(`${MODULE_ID} | a delayed save's card`, error); }
            // (Not made: the claim let go, so its next turn start tries again.)
            if (!card?.id) { await Promise.resolve(effect.update({ [`flags.${MODULE_ID}.delayedSave.-=lastCard`]: null })).catch(() => null); continue; }
            await Promise.resolve(effect.update({ [`flags.${MODULE_ID}.delayedSave.lastCard`]: card.id })).catch(() => null);
        }
    }
}
async function delayedRolled(card, state, actor, effect, degree, done, said) {
    const flag = effect.flags[MODULE_ID].delayedSave;
    if (flag.lastCard && flag.lastCard !== card.id && flag.lastCard !== state.claim) return done(`${said}; another card for it was posted.`);
    const condition = flag.conditions?.[degree] ?? null;
    let line = `${said}: no effect.`;
    if (condition) {
        const held = actor.itemTypes.condition.find((entry) => entry.slug === condition.slug && entry.active !== false);
        if (!held || (Number(held.value) || 0) < condition.value) {
            if (held) await game.pf2e.ConditionManager.updateConditionValue(held.id, actor, condition.value);
            else await actor.increaseCondition(condition.slug, condition.value ? { value: condition.value } : {});
        }
        line = `${said}: ${condition.slug}${condition.value ? ` ${condition.value}` : ""}.`;
    }
    if (actor.items.has(effect.id)) await effect.delete();
    return done(line);
}

// (2026-12-20, Astra's full Ability review standards 2/3.) The condition an escalate tracker steps: the one it recorded, by id; an older
// tracker's, the creature's only one of that slug (several: none — not guessed).
function trackedCondition(actor, flag) {
    const all = actor.itemTypes.condition.filter((condition) => condition.slug === flag.condition && condition.active !== false);
    if (flag.conditionId) return all.find((condition) => condition.id === flag.conditionId) ?? null;
    return all.length === 1 ? all[0] : null;
}
const hiddenToken = (token) => Boolean(token?.hidden ?? token?.document?.hidden);
const audienceOf = (actor) => (game.users?.filter?.((user) => user.isGM || actor?.testUserPermission?.(user, "OWNER")) ?? []).map((user) => user.id);
const gmIds = () => (game.users?.filter?.((user) => user.isGM) ?? []).map((user) => user.id);

// Ends it: the Effect (a granted condition goes with it), the condition an escalate tracker keeps — back to the value the creature had
// before, or gone when it had none — and what it also ends (only a creature's single one of that slug; several, the GM's to pick); a line
// in the chat, the GMs' and its owners' for a hidden creature.
async function endIt(actor, effect, flag, line, token = null) {
    // (Follow-up audit C2, Astra's hold 2: the removal read back — refused, or a throw, and it doesn't say it ended: the GM's, by hand.)
    if (actor.items.has(effect.id)) await Promise.resolve(effect.delete()).catch((error) => console.error(`${MODULE_ID} | removing ${effect.name}`, error));
    if (actor.items.has(effect.id)) {
        await ChatMessage.create({ whisper: gmIds(), content: `<p>${escapeHTML(actor.name)}: ${escapeHTML(flag.what ?? effect.name)} should end, but its effect couldn't be removed — remove it by hand.</p>` }).catch(() => null);
        return false;
    }
    // (Hold 1: the same roll option still on from the creature's own sheet switch — its die doesn't end with the effect.)
    const switched = switchesOn(actor, effect.system?.rules);
    if (switched.length) await ChatMessage.create({ whisper: gmIds(), content: `<p>${escapeHTML(switchWords(actor, switched, `what ${flag.what ?? effect.name} gave`))}</p>` }).catch(() => null);
    const unsure = [];
    if (flag.condition) {
        const held = trackedCondition(actor, flag);
        const baseline = Number(flag.baseline) || 0;
        if (held && baseline > 0 && Number(held.value) > baseline) await game.pf2e.ConditionManager.updateConditionValue(held.id, actor, baseline).catch(() => null);
        else if (held && !(baseline > 0)) await actor.deleteEmbeddedDocuments("Item", [held.id]).catch(() => null);
        else if (!held && actor.itemTypes.condition.some((condition) => condition.slug === flag.condition)) unsure.push(flag.condition);
    }
    for (const slug of flag.alsoEnds ?? []) {
        const held = actor.itemTypes.condition.filter((condition) => condition.slug === slug);
        if (held.length === 1) await actor.deleteEmbeddedDocuments("Item", [held[0].id]).catch(() => null);
        else if (held.length > 1) unsure.push(slug);
    }
    const secret = hiddenToken(token);
    await ChatMessage.create({ content: `<p>${escapeHTML(line)}</p>`, speaker: secret ? { alias: "GM" } : ChatMessage.getSpeaker({ actor, token: token ?? undefined }), ...(secret ? { whisper: audienceOf(actor) } : {}) });
    if (unsure.length) await ChatMessage.create({ whisper: gmIds(), content: `<p>${escapeHTML(actor.name)}: ${escapeHTML(unsure.join(", "))} — more than one source, or not the one it gave; end the right one by hand.</p>` }).catch(() => null);
    return true;
}

// --- The roll ---------------------------------------------------------------------

async function rolled(message) {
    const context = message.flags?.pf2e?.context;
    const identifier = String(context?.identifier ?? message.rolls?.[0]?.options?.identifier ?? "");
    if (!identifier.startsWith(PREFIX) || !context?.outcome) return;
    const card = game.messages.get(identifier.slice(PREFIX.length));
    const state = card?.flags?.[MODULE_ID]?.[FLAG];
    if (!state || state.status !== "open") return;
    const actor = await fromUuid(state.actorUuid);
    const effect = actor?.items.get(state.effectId);
    const flag = effect?.flags?.[MODULE_ID]?.saveEnds;
    const token = state.tokenUuid ? await fromUuid(state.tokenUuid) : null;
    const said = `${state.name}: ${DEGREE_WORDS[context.outcome] ?? context.outcome}`;
    // (Follow-up audit C2, Astra's hold 2: a creature hidden since its card was posted in the open — the open card says only that it was rolled; its
    // result goes to the GMs and its owners.)
    const quiet = hiddenToken(token) && !card.whisper?.length;
    const done = async (result) => {
        if (quiet) await ChatMessage.create({ whisper: audienceOf(actor), speaker: { alias: "GM" }, content: `<p>${escapeHTML(result)}</p>` }).catch(() => null);
        const shown = quiet ? `${state.ability}: rolled — the result is the GM's.` : result;
        return card.update({ content: recurringCardHTML({ ...state, status: "done", result: shown }), [`flags.${MODULE_ID}.${FLAG}`]: { ...state, status: "done", result: shown } });
    };
    if (state.delayed) return actor && effect?.flags?.[MODULE_ID]?.delayedSave ? delayedRolled(card, state, actor, effect, context.outcome, done, said) : done(`${said}; the effect was already gone.`);
    if (!actor || !effect || !flag) return done(`${said}; the effect was already gone.`);
    // (A card from an earlier turn than the tracker's latest: refused — it can't end a later turn's effect.)
    if (state.turn && flag.lastCard && flag.lastCard !== card.id) return done(`${said}; a newer save card replaced this one.`);
    const slug = flag.condition ?? flag.slug ?? null;
    const held = flag.condition ? trackedCondition(actor, flag) : slug ? actor.itemTypes.condition.find((condition) => condition.slug === slug && condition.active) : null;
    const result = degreeResult(flag, context.outcome, Number(held?.value) || 0);
    if (result.kind === "end") {
        if (!(await endIt(actor, effect, flag, `${state.name} is free of ${state.what}.`, token))) return done(`${said}: it should end, but its effect is still there — the GM removes it.`);
        return done(`${said}: it ends.`);
    }
    if (result.kind === "set" && held) {
        await game.pf2e.ConditionManager.updateConditionValue(held.id, actor, result.value);
        // (2026-10-27, Dreaming Round: the condition its value brings, escalate.atValue.)
        if (result.then && !actor.hasCondition?.(result.then)) await actor.increaseCondition?.(result.then);
        return done(`${said}: ${held.name.replace(/\s*\d+$/, "")} ${result.value}${result.then ? `, and it's ${result.then}` : ""}.`);
    }
    if (result.kind === "reduce") {
        const left = (Number(effect.system?.duration?.value) || 0) - 1;
        if (effect.system?.duration?.unit !== "rounds" || left <= 0) {
            if (!(await endIt(actor, effect, flag, `${state.name} is free of ${state.what}.`, token))) return done(`${said}: its last round is gone, but its effect is still there — the GM removes it.`);
            return done(`${said}: its last round is gone; it ends.`);
        }
        await effect.update({ "system.duration.value": left });
        return done(`${said}: a round off (${left} left).`);
    }
    if (result.kind === "drop") {
        await effect.update({ [`flags.${MODULE_ID}.saveEnds.dc`]: result.dc });
        return done(`${said}: it lasts; the next save is DC ${result.dc}.`);
    }
    return done(`${said}: it lasts.`);
}

// --- Buttons ----------------------------------------------------------------------

function wire(message, html) {
    const state = message.flags?.[MODULE_ID]?.[FLAG];
    if (!state || state.kind !== "recurring") return;
    for (const button of html.querySelectorAll("[data-aar-recurring]")) {
        if (button.dataset.wired) continue;
        button.dataset.wired = "1";
        button.addEventListener("click", () => press(message, button.dataset.aarRecurring).catch((error) => ui.notifications.error(error.message)));
    }
}

async function press(message, action) {
    const state = message.flags?.[MODULE_ID]?.[FLAG];
    if (!state) return;
    if (action === "yes" || action === "no") {
        if (!game.user.isGM) return ui.notifications.warn("The GM answers this.");
        const next = action === "yes" ? { ...state, status: "open" } : { ...state, status: "done", result: `${state.name}: no save this turn.` };
        // (A delayed save the GM says doesn't apply: its note goes too.)
        if (action === "no" && state.delayed) {
            const actor = await fromUuid(state.actorUuid).catch(() => null);
            const effect = actor?.items?.get?.(state.effectId);
            if (effect?.flags?.[MODULE_ID]?.delayedSave) await effect.delete();
            next.result = `${state.name}: it doesn't qualify; no save.`;
        }
        return message.update({ content: recurringCardHTML(next), [`flags.${MODULE_ID}.${FLAG}`]: next });
    }
    if (action !== "roll" || state.status !== "open") return;
    const actor = await fromUuid(state.actorUuid);
    if (!actor) return ui.notifications.warn("That creature isn't here.");
    if (!game.user.isGM && !actor.isOwner) return ui.notifications.warn(`Only ${state.name}'s owner or the GM rolls this.`);
    // (Follow-up audit C2, Astra's hold 2: a creature hidden from the players — when the card was posted, or since — rolls for the GMs only.)
    const rollToken = state.tokenUuid ? await Promise.resolve(fromUuid(state.tokenUuid)).catch(() => null) : null;
    const secret = hiddenToken(rollToken) || Boolean(message.whisper?.length) ? { messageMode: "gm", rollMode: "gmroll" } : {};
    // (Follow-up audit C2, Consume Poison: a flat check — PF2e's, a d20 alone against the DC.)
    if (state.save === "flat") {
        const { Check, CheckModifier } = game.pf2e ?? {};
        if (!Check?.roll || !CheckModifier) return ui.notifications.warn("PF2e's check roller isn't available.");
        return Check.roll(new CheckModifier(`${state.ability}: flat check`, { modifiers: [] }, []), { actor, type: "flat-check", identifier: `${PREFIX}${message.id}`, ...secret, dc: { value: state.dc, label: `${state.ability} DC` }, options: new Set(), domains: [], traits: [], skipDialog: true });
    }
    const statistic = actor.saves?.[state.save] ?? actor.getStatistic?.(state.save);
    if (!statistic) return ui.notifications.warn(`${state.name} has no ${state.save} save.`);
    // (A delayed save's traits — the fumes' poison —, as the roll options PF2e's bonuses key on.)
    await statistic.roll({ dc: { value: state.dc, label: `${state.ability} DC` }, identifier: `${PREFIX}${message.id}`, skipDialog: true, ...secret, ...(state.traits?.length ? { extraRollOptions: state.traits.map((trait) => `item:trait:${trait}`) } : {}) });
}

// (For the tests: a card's button press, as its click.)
export { press as pressRecurring };
