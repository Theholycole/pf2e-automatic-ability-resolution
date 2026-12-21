import { degreeFrom } from "../src/live/card.js";
import { serially } from "./serial.js";
const ID = "pf2e-automatic-ability-resolution";
const warn = text => { ui.notifications.warn(text); return null; };
const blocked = text => Object.assign(new Error(text), { blocked: true });
const confirm = (title, question) => foundry.applications.api.DialogV2.confirm({
    window: { title }, content: "<p>" + question + "</p>", rejectClose: false
});
const held = actor => (actor.itemTypes?.effect ?? []).filter(e => !e.isExpired && !e.system?.expired && !e.remainingDuration?.expired);
const stamp = effect => effect?.flags?.[ID]?.curse;
// Keep a failed timestamp write from granting another roll this hour.
const missedHours = new Map();
const secret = { messageMode: "gm", rollMode: "gmroll", skipDialog: true };
const whisper = async text => {
    const sent = await ChatMessage.create({ speaker: { alias: "Curse" }, content: "<p>" + text + "</p>",
        whisper: ChatMessage.getWhisperRecipients("GM").map(u => u.id) }).catch(() => null);
    if (!sent) warn(text);
    return null;
};

export function playCurse({ item, plan, source, targets, refusal, encounter, uses, post }) {
    const actor = item.actor;
    const { kind, below, once } = plan.curse;
    const key = actor.uuid + ":curse:" + kind;
    const from = source?.document ?? source;
    const to = targets[0]?.document ?? targets[0];
    const victim = to?.actor?.uuid;
    const combat = encounter(from);
    const count = once && combat ? { key, combatId: combat.id, round: combat.round } : null;
    return serially(key, async () => {
        if (!from?.uuid) return warn("Place the source token to measure this curse.");
        const reason = refusal(plan, item.name, from, targets);
        if (reason) return warn(reason);
        const enough = () => !below || actor.system.attributes.hp.value < below;
        if (!enough()) return warn("Black Cat Curse requires fewer than " + below + " HP.");
        if (count && uses(key, { id: count.combatId, round: count.round })) return warn(item.name + " was already used this round.");
        if (kind === "cat" && !await confirm(item.name, "Can Mistress Dusklight see this creature?")) return null;
        const [a, b] = await Promise.all([fromUuid(from.uuid), fromUuid(to.uuid)]);
        if (!a || a.actor?.uuid !== actor.uuid || !b || b.actor?.uuid !== victim || !enough() || refusal(plan, item.name, a, [b]))
            return warn("The curse requirements changed. Choose again.");
        const now = encounter(a);
        if (once && (now?.id !== combat?.id || now?.round !== count?.round)) return warn("The encounter changed. Use the ability again.");
        return post({ item, plan: { ...plan, useCount: count }, sourceActor: actor, sourceToken: a, tokens: [b] });
    });
}

function idols(value) {
    const item = game.pf2e.ConditionManager.getCondition("stupefied");
    if (!item) throw blocked("Stupefied could not be found. Track the curse and condition by hand.");
    // A prepared condition belongs only to this Effect. Discarding the last
    // object removes this grant without lowering any other Stupefied source.
    return [{ key: "GrantItem", inMemoryOnly: true, uuid: item._stats?.compendiumSource ?? item.sourceId ?? item.uuid,
        alterations: [{ mode: "override", property: "badge-value", value }] }];
}
const possesses = () => confirm("Curse of Defiled Idols", "Does the creature currently possess any religious object corrupted by this curse?");

export async function applyCurse(actor, note, state) {
    const spec = state.plan.curse;
    const source = state.source.actorUuid;
    const now = game.time.worldTime;
    const mark = { kind: spec.kind, source, application: state.applicationId, since: now };
    const data = { name: state.ability.name, type: "effect", img: "icons/svg/book.svg",
        flags: { [ID]: { curse: mark } }, system: {
            description: { value: "<p>" + note.text + "</p>" }, rules: [],
            duration: spec.hours ? { value: spec.hours, unit: "hours", expiry: "turn-start" } : { value: -1, unit: "unlimited", expiry: null },
            start: { value: now, initiative: null }
        } };
    if (spec.kind === "grave") {
        const hag = await fromUuid(source);
        if (Number.isFinite(hag?.level)) data.system.level = { value: hag.level };
        data.system.description.value += "<p>DC " + spec.flat + " flat check at each event.</p>";
    }
    if (spec.kind === "cat") {
        const template = await fromUuid(spec.effect);
        const rule = template?.system?.rules?.find(r => r.key === "RollTwice" && r.keep === "lower" &&
            r.selector?.length === 2 && r.selector.includes("attack") && r.selector.includes("saving-throw"));
        if (!rule) throw blocked("Black Cat Curse's linked rule could not be read. Apply the printed curse by hand.");
        if (held(actor).some(e => e.sourceId === spec.effect || e._stats?.compendiumSource === spec.effect || stamp(e)?.kind === "cat"))
            throw blocked("Black Cat Curse is already active. Its misfortune was not added twice.");
        data._stats = { compendiumSource: spec.effect };
        data.system.rules = [structuredClone(rule)];
        data.img = template.img ?? data.img;
    }
    if (spec.kind === "idols" && await possesses()) data.system.rules = idols(spec.value);
    const target = await fromUuid(state.targets[0].tokenUuid);
    if (target?.actor?.uuid !== actor.uuid) throw blocked("The curse target changed. No curse applied.");
    try { await actor.createEmbeddedDocuments("Item", [data]); } catch { /* Verify a late creation below. */ }
    const made = held(actor).find(e => stamp(e)?.application === mark.application);
    if (!made) throw blocked("The curse effect was not created. Apply it by hand.");
    state.curseId = made.id;
    return spec.kind === "idols" ? (data.system.rules.length ? "Stupefied while holding corrupted objects." : "No corrupted objects held.") : null;
}

async function remove(actor, effect) {
    try { await effect.delete(); } catch { /* Check the embedded collection. */ }
    return whisper(held(actor).some(e => e.id === effect.id) ? "The curse should end. Remove its effect by hand." : "The curse ended.");
}

async function counteract(spec, current) {
    const choice = await foundry.applications.api.DialogV2.wait({
        window: { title: "Resentful Possession" }, rejectClose: false,
        content: '<p>Only for a would-be ally casting an ally-only spell. Enter the caster’s final counteract modifier and rank.</p><label>Modifier <input name="modifier" type="number" required></label><label>Rank <input name="rank" type="number" min="1" max="10" required></label>',
        buttons: [{ action: "roll", label: "Roll counteract", callback: (_, button) => {
            const form = button.form;
            return [form.elements.modifier.valueAsNumber, form.elements.rank.valueAsNumber];
        } }, { action: "cancel", label: "Cancel", callback: () => null }]
    });
    if (!Array.isArray(choice)) return null;
    if (!current()) throw new Error("The fragment expired.");
    const [modifier, rank] = choice;
    if (!Number.isInteger(modifier) || !Number.isInteger(rank) || rank < 1 || rank > 10) return warn("Enter a modifier and counteract rank.");
    const roll = await new Roll("1d20 + @modifier", { modifier }).evaluate();
    await roll.toMessage({ speaker: { alias: "Resentful Possession" }, flavor: "Counteract DC " + spec.counteract }, secret);
    const die = roll.dice[0].total;
    const degree = degreeFrom(roll.total, die, spec.counteract);
    const reach = { criticalFailure: -Infinity, failure: -1, success: 1, criticalSuccess: 3 };
    const passed = rank + reach[degree] >= Math.ceil(spec.level / 2);
    return whisper(passed ? "The spell can affect the creature. The fragment remains." : "The spell has no effect. The fragment remains.");
}

export async function curseEvent(state, action) {
    if (state.status !== "applied" || !state.curseId) throw new Error("No applied curse on this card.");
    const actor = await fromUuid(state.targets[0].actorUuid);
    const current = () => actor && held(actor).find(e => e.id === state.curseId && stamp(e)?.application === state.applicationId);
    const effect = current();
    if (!effect) throw new Error("This curse is no longer active.");
    const spec = state.plan.curse;
    if (spec.kind === "fragment" && action === "curse-spell") return counteract(spec, current);
    if (spec.kind === "idols" && action === "curse-objects") {
        const rules = await possesses() ? idols(spec.value) : [];
        if (!current()) throw new Error("The curse ended.");
        await effect.update({ "system.rules": rules });
        if (current()?.system.rules.length !== rules.length) return warn("Check the curse's Stupefied grant by hand.");
        return whisper(rules.length ? "The curse grants Stupefied while the creature holds corrupted objects." : "The curse no longer grants Stupefied.");
    }
    if (spec.kind === "grave") {
        const hag = await fromUuid(stamp(effect).source);
        if (hag?.isDead) return remove(actor, effect);
        if (action === "curse-release" && await confirm(state.ability.name, "Has the hag released this curse or been slain?")) return remove(actor, effect);
        if (!["curse-night", "curse-burial"].includes(action)) return null;
        const { Check, CheckModifier } = game.pf2e;
        const roll = await Check.roll(new CheckModifier(state.ability.name, { modifiers: [] }, []),
            { actor, type: "flat-check", ...secret, dc: { value: spec.flat }, options: new Set(), domains: [], traits: [] });
        if (!roll || !current()) return null;
        return whisper(roll.total >= spec.flat ? "Nothing manifests." : action === "curse-night"
            ? "An incorporeal undead of the hag's level harasses the victim tonight."
            : "A corporeal undead of the hag's level animates and attacks.");
    }
    if (spec.kind !== "cat" || action !== "curse-hour") throw new Error("That event does not belong to this curse.");
    const now = game.time.worldTime;
    const key = stamp(effect).application;
    const last = Math.max(stamp(effect).last ?? stamp(effect).since, missedHours.get(key) ?? -Infinity);
    if (now - last < 3600) return warn("Wait one hour before a new save.");
    const save = actor.saves?.will ?? actor.getStatistic?.("will");
    if (!save) return warn("No Will statistic. Roll the save by hand.");
    const roll = await save.roll({ ...secret, dc: { value: state.check.dc }, extraRollOptions: state.plan.traits.map(t => "item:trait:" + t) });
    if (!roll || !current()) return null;
    try { await effect.update({ ["flags." + ID + ".curse.last"]: now }); } catch { /* Read back. */ }
    if (stamp(current())?.last !== now) {
        missedHours.set(key, now);
        warn("The hour was not saved. Track the next attempt by hand after a reload.");
    } else missedHours.delete(key);
    if (roll.options?.degreeOfSuccess >= 2) return remove(actor, effect);
    if (roll.options?.degreeOfSuccess == null) return warn("Check the save result and remove the curse by hand on success.");
    return whisper("The curse persists. Try again in one hour.");
}
