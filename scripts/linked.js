import { serially } from "./serial.js";

const ID = "pf2e-automatic-ability-resolution";
const flags = doc => doc.flags?.[ID] ?? {};
const conditions = actor => actor.itemTypes?.condition ?? [];
const effects = actor => actor.itemTypes?.effect ?? [];
const warn = message => ui.notifications.warn(message);
const blocked = message => { throw Object.assign(new Error(message), { blocked: true }); };
const shadowKey = actor => "shadow:" + actor.uuid;

// A new use ends the previous mark even if this save succeeds. Old unrolled
// cards cannot change the new quarry. Only the source actor holds a modifier.
export function startShadow(actor, post) {
    return serially(shadowKey(actor), async () => {
        const use = foundry.utils.randomID();
        const message = await post(use);
        if (!message) return null;
        await actor.setFlag(ID, "shadowUse", use).catch(() => null);
        if (actor.getFlag(ID, "shadowUse") !== use) warn("Mimic Shadow could not record this use. Resolve the shadow by hand.");
        for (const effect of effects(actor).filter(e => flags(e).shadow)) {
            await effect.delete().catch(() => null);
            if (effects(actor).some(e => e.id === effect.id)) warn("Remove the previous Mimic Shadow effect by hand.");
        }
        return message;
    });
}

export async function markShadow(state, target) {
    const source = await fromUuid(state.source.actorUuid);
    if (!source) blocked("The peryton is gone.");
    return serially(shadowKey(source), async () => {
        const { shadow, shadowUse } = state.plan;
        if (!shadowUse || source.getFlag(ID, "shadowUse") !== shadowUse) blocked("A later use replaced this shadow or its record is missing.");
        if (effects(source).some(e => flags(e).shadow)) blocked("Mimic Shadow is already on the peryton. Check the existing effect.");
        // PF2e builds self:signature from actor UUID, then projects it onto target options.
        const rules = target.signature ? ["attack", "strike-damage"].map(selector => ({
            key: "FlatModifier", type: "status", value: shadow.bonus, selector,
            predicate: ["target:signature:" + target.signature]
        })) : [];
        const [effect] = await source.createEmbeddedDocuments("Item", [{
            type: "effect", name: "Mimic Shadow", img: "icons/svg/aura.svg",
            flags: { [ID]: { shadow: { actor: target.uuid, hit: shadow.hit, ability: state.ability.uuid } } },
            system: { rules, duration: { value: shadow.hours, unit: "hours", expiry: "turn-start", sustained: false } }
        }]) ?? [];
        if (!effect || !effects(source).some(e => e.id === effect.id)) blocked("Mimic Shadow was not added. Track its bonus and saves by hand.");
        if (!rules.length) warn("No PF2e signature. Add the status bonus by hand against this creature only.");
        return "The peryton now mimics this creature's shadow.";
    });
}

export function shadowHit(effect, target, strike) {
    const mark = flags(effect).shadow;
    return mark?.actor === target?.actor?.uuid && ["weapon", "melee"].includes(strike?.type) ? mark : null;
}

export function raiseFear(actor, setCondition) {
    return serially("fear:" + actor.uuid, async () => {
        const current = () => Math.max(0, ...conditions(actor).filter(c => c.slug === "frightened" && c.active !== false).map(c => Number(c.value) || 0));
        const next = current() + 1;
        await setCondition(actor, "frightened", next);
        if (current() < next) blocked("Frightened did not increase. Check immunity or apply it by hand.");
        return "Frightened increased to " + next + ".";
    });
}

const voidDamage = actor => conditions(actor).filter(c => c.slug === "persistent-damage" && c.system?.persistent?.damageType === "void");

// Grant a separate contribution. Removing the granter removes only its own
// Enfeebled, even if another source is supplying a stronger value.
export async function disrupt(actor, qi, damage) {
    return serially("disrupt:" + actor.uuid, async () => {
        const before = new Set(voidDamage(actor).map(c => c.id));
        const receipt = await damage();
        const added = voidDamage(actor).filter(c => !before.has(c.id) && receipt?.persistent.includes(c.id));
        if (added.length !== 1) return "No unique new persistent void condition. Check Enfeebled by hand.";
        const id = added[0].id;
        const [effect] = await actor.createEmbeddedDocuments("Item", [{
            type: "effect", name: "Disrupt Qi", img: "icons/svg/downgrade.svg",
            flags: { [ID]: { qiDamage: id } },
            system: { duration: { unit: "unlimited", value: -1, expiry: null, sustained: false },
                rules: [{ key: "GrantItem", uuid: qi.uuid, flag: "condition", allowDuplicate: true,
                    alterations: [{ mode: "override", property: "badge-value", value: qi.value }],
                    onDeleteActions: { granter: "cascade", grantee: "cascade" } }] }
        }]) ?? [];
        if (!effect || !effects(actor).some(e => e.id === effect.id)) return "Persistent damage was added. Apply Enfeebled by hand.";
        if (!voidDamage(actor).some(c => c.id === id)) await endQi(added[0], actor);
        return "Enfeebled " + qi.value + " lasts until this persistent void damage ends.";
    });
}

export async function endQi(condition, actor = condition.actor) {
    if (!actor || condition.slug !== "persistent-damage") return;
    for (const effect of effects(actor).filter(e => flags(e).qiDamage === condition.id)) {
        await effect.delete().catch(() => null);
        if (effects(actor).some(e => e.id === effect.id)) warn("Disrupt Qi ended. Remove its effect by hand.");
    }
}

// Match only this application. PF2e supplies the actual HP and temp HP losses
// and the IDs of newly created persistent conditions on its damage message.
export async function linkedDamage(actor, options) {
    const marker = "aar:linked:" + foundry.utils.randomID();
    let receipt = null;
    const hook = Hooks.on("preCreateChatMessage", message => {
        const data = message.flags?.pf2e;
        if (data?.context?.type !== "damage-taken" || !data.context.options?.includes(marker)) return;
        if (options.token?.hidden) message.updateSource({ whisper: game.users.filter(u => u.isGM).map(u => u.id) });
        const applied = data.appliedDamage;
        if (applied && (applied.uuid !== actor.uuid || applied.isHealing)) return;
        const lost = (applied?.updates ?? []).reduce((sum, u) => /^system\.attributes\.hp\.(value|temp)$/.test(u.path) ? sum + Number(u.value) : sum, 0);
        receipt = { lost, persistent: applied?.persistent ?? [] };
    });
    try {
        await actor.applyDamage({ ...options, rollOptions: new Set([...(options.rollOptions ?? []), marker]) });
        return receipt;
    } finally { Hooks.off("preCreateChatMessage", hook); }
}
