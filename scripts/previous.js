import { serially } from "./serial.js";

const ID = "pf2e-automatic-ability-resolution";
const warn = text => ui.notifications.warn(text);
const blocked = message => { throw Object.assign(new Error(message), { blocked: true }); };
const effects = actor => actor?.itemTypes?.effect ?? [];
const mark = effect => effect.flags?.[ID]?.previous;
const active = () => game.user.isGM && (game.users.activeGM?.isSelf ?? true);
const gms = () => game.users.filter(user => user.isGM).map(user => user.id);
const token = async (uuid, actor) => {
    const doc = uuid && await fromUuid(uuid);
    return doc?.actor?.uuid === actor ? doc : null;
};
const position = doc => ({ x: doc.x, y: doc.y, elevation: doc.elevation });
export const together = (a, b) => a && b && a.parent?.uuid === b.parent?.uuid &&
    (a.level?.id ?? a.level) === (b.level?.id ?? b.level) &&
    a.x === b.x && a.y === b.y && a.elevation === b.elevation;

// The victim holds both kinds of link. Only its own attacks see this specific wisp as off-guard.
export async function attachPrevious(state, actor, target) {
    const { plan, source } = state;
    const shroud = plan.previous === "shroud";
    const host = await token(target.tokenUuid, actor.uuid);
    if (!host) blocked("The struck creature is gone.");
    const link = { kind: plan.previous, host: host.uuid, actor: actor.uuid, source: source.tokenUuid, caster: source.actorUuid, dc: plan.tooth?.dc };
    const key = shroud ? source.actorUuid : actor.uuid;
    return serially("previous:" + key, async () => {
        const wisp = shroud && await token(link.source, link.caster);
        if (shroud && !together(wisp, host)) blocked("The wisp must still be in this creature's space.");
        if (shroud && [...host.parent.tokens].some(t => effects(t.actor).some(e => mark(e)?.kind === "shroud" && mark(e).caster === link.caster)))
            blocked("The wisp is already attached.");
        const slug = "shroud-" + (wisp?.id ?? "").toLowerCase();
        const rules = shroud ? [
            { key: "TokenMark", slug, uuid: wisp.uuid },
            { key: "EphemeralEffect", affects: "target", selectors: ["strike-attack-roll", "spell-attack-roll"], uuid: plan.offGuard,
                predicate: [{ or: ["target:mark:" + slug, "self:mark:" + slug] }] }
        ] : [{ key: "GrantItem", uuid: plan.tooth.uuid, flag: "drained", allowDuplicate: true,
            alterations: [{ mode: "override", property: "badge-value", value: plan.tooth.value }],
            onDeleteActions: { granter: "cascade", grantee: "restrict" } }];
        const name = shroud ? "Shroud" : "Embedded tooth";
        const [effect] = await actor.createEmbeddedDocuments("Item", [{
            type: "effect", name, img: shroud ? "icons/svg/mystery-man.svg" : "icons/svg/blood.svg",
            flags: { [ID]: { previous: link } },
            system: { duration: { value: -1, unit: "unlimited", expiry: null, sustained: false }, rules,
                description: { value: "<p>" + plan.notes[0] + "</p>" } }
        }]) ?? [];
        if (!effect || !effects(actor).some(e => e.id === effect.id)) blocked(name + " wasn't added. Track it by hand.");
        const words = shroud ? "Spend a move action on the victim's turn to attempt Reflex against the wisp's Acrobatics DC."
            : "Select the helper. This replaces the normal First Aid result. Leave persistent bleed in place.";
        const button = shroud ? "Escape Shroud" : "Remove tooth (Medicine DC " + link.dc + ")";
        const posted = await Promise.resolve().then(() => ChatMessage.create({ speaker: { alias: "GM" }, whisper: gms(),
            flags: { [ID]: { previousCheck: { actor: actor.uuid, effect: effect.id } } },
            content: '<p>' + name + " — " + String(host.name).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;") + ". " + words + '</p><button type="button" data-previous-check>' + button + '</button>'
        })).catch(() => null);
        if (!posted) warn(name + " is in place. Resolve its removal by hand.");
        return name + " is in place.";
    });
}

export function previousCheck(flag) {
    if (!active()) return warn("Use this on the active GM's client.");
    return serially("previous-check:" + flag.actor + ":" + flag.effect, async () => {
        const actor = await fromUuid(flag.actor);
        const effect = effects(actor).find(e => e.id === flag.effect);
        const link = effect && mark(effect);
        if (!link) return warn("That effect is gone.");
        const host = await token(link.host, flag.actor);
        if (!host) return warn("The victim is gone.");
        const shroud = link.kind === "shroud";
        const wisp = shroud && await token(link.source, link.caster);
        const turn = () => [...(game.combats ?? [])].find(c => c.started &&
            [...c.combatants].some(m => m.token?.uuid === link.host));
        const combat = shroud && turn();
        if (combat && combat.combatant?.token?.uuid !== link.host) return warn("Spend the move action on the victim's turn.");
        const selected = canvas.tokens?.controlled ?? [];
        const roller = shroud ? host : selected.length === 1 && selected[0].document;
        const dc = shroud ? wisp?.actor.getStatistic("acrobatics")?.dc?.value : link.dc;
        const statistic = roller?.actor?.getStatistic?.(shroud ? "reflex" : "medicine");
        if (!statistic || !Number.isFinite(dc) || roller.parent?.uuid !== host.parent?.uuid || (!shroud && (roller.level?.id ?? roller.level) !== (host.level?.id ?? host.level)))
            return warn(shroud ? "Check the wisp and victim." : "Select one helper in the scene to Administer First Aid.");
        const roll = await statistic.roll({ dc: { value: dc }, ...(shroud ? {} : { extraRollOptions: ["action:administer-first-aid"] }), messageMode: "gm", rollMode: "gmroll" });
        if (![2, 3].includes(roll?.options?.degreeOfSuccess)) return;
        if (!effects(actor).includes(effect) || !await token(link.host, flag.actor)) return;
        await effect.delete().catch(() => null);
        if (effects(actor).some(e => e.id === effect.id)) warn("Successful check. Remove the effect by hand.");
        else ui.notifications.info?.(shroud ? "Shroud ended." : "Tooth removed. Bleeding is unchanged.");
    });
}

export async function followShadow(host, changes, options = {}) {
    if (!active() || options.previousFollow || !["x","y","elevation","level"].some(k => k in changes)) return;
    for (const effect of effects(host.actor)) {
        const link = mark(effect);
        if (link?.kind !== "shroud" || link.host !== host.uuid) continue;
        await serially("previous:" + link.caster, async () => {
            const wisp = await token(link.source, link.caster);
            if (!effects(host.actor).includes(effect)) return;
            if (wisp && wisp.parent === host.parent && (wisp.level?.id ?? wisp.level) === (host.level?.id ?? host.level))
                await wisp.update(position(host), { previousFollow: true }).catch(() => null);
            if (!together(wisp, host)) warn("Move the attached wisp with the creature by hand.");
        });
    }
}

export function wirePrevious(message, html) {
    const flag = message.flags?.[ID]?.previousCheck;
    if (!flag || !message.author?.isGM) return;
    for (const button of html.querySelectorAll?.("[data-previous-check]") ?? []) {
        if (button.dataset.wired) continue;
        button.dataset.wired = "1";
        button.addEventListener("click", () => previousCheck(flag).catch(error => warn(error.message)));
    }
}
