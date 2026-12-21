import { box, gridOf } from "./auras.js";
import { serially } from "./serial.js";
import { degreeFrom } from "../src/live/card.js";

const ID = "pf2e-automatic-ability-resolution";
const doc = token => token?.document ?? token;
const warn = text => { ui.notifications.warn(text); return null; };
const has = (actor, trait) => actor?.traits?.has?.(trait) || actor?.system?.traits?.value?.includes(trait);
const level = actor => actor?.level ?? actor?.system?.details?.level?.value;
const drained = actor => Number(actor.getCondition?.("drained")?.value ??
    actor.itemTypes?.condition?.find(c => c.slug === "drained" && c.active)?.value ?? 0);
const current = async (token, uuid) => {
    const now = await fromUuid(token.uuid).catch(() => null);
    return now?.actor?.uuid === uuid ? now : null;
};

async function choose(question) {
    try {
        return await foundry.applications.api.DialogV2.confirm({ window: { title: "Confirm the ability" },
            content: "<p>" + question + "</p>", rejectClose: true });
    } catch { return null; }
}

// Bursts originate at an intersection. The four squares touching it are
// the first ring. Measure to the closest part of a larger creature.
export function burstDistance(token, point, grid) {
    const r = box(token, grid.size);
    const gap = (p, start, length) => Math.max(0, start - p, p - start - length);
    const dx = gap(point.x, r.x, r.w) / grid.size, dy = gap(point.y, r.y, r.h) / grid.size;
    const h = Math.abs(r.elevation - point.elevation) / grid.gridFeet;
    const [first, second, third] = [dx, dy, h].sort((a,b) => b-a);
    return (1 + first + Math.floor((second + third) / 2)) * grid.gridFeet;
}

export function pickBurst(source) {
    const stage = globalThis.canvas?.stage;
    if (!stage?.on || canvas.scene?.id !== source.parent.id) return null;
    ui.notifications.info?.("Click the burst centre. Right-click or Escape cancels.");
    return new Promise(resolve => {
        const end = point => {
            stage.off("pointerdown", click);
            document.removeEventListener("keydown", key);
            Hooks.off("canvasTearDown", cancel);
            clearTimeout(timer);
            resolve(point);
        };
        const cancel = () => end(null);
        const key = e => { if (e.key === "Escape") cancel(); };
        const click = e => {
            if (e.button === 2 || canvas.scene?.id !== source.parent.id) return cancel();
            const p = e.getLocalPosition?.(stage) ?? e.data?.getLocalPosition?.(stage);
            if (!p) return cancel();
            const size = source.parent.grid.size;
            const {x,y} = canvas.grid.getTopLeftPoint({x:p.x + size/2,y:p.y + size/2});
            end({x,y,elevation:source.elevation ?? 0});
        };
        const timer = setTimeout(cancel, 120000);
        stage.on("pointerdown", click);
        document.addEventListener("keydown", key);
        Hooks.on("canvasTearDown", cancel);
    });
}

function automatic(plan) {
    const copy = structuredClone(plan);
    copy.resolution.kind = "check";
    copy.resolution.check = { roll: "automatic", statistic: "automatic" };
    copy.resolution.outcomes.success = copy.resolution.outcomes.failure;
    delete copy.trigger.immunity;
    return copy;
}

const liveStares = (actor, source) => (actor.itemTypes?.effect ?? []).filter(effect =>
    !effect.isExpired && !effect.system?.expired &&
    ((effect.sourceId ?? effect._stats?.compendiumSource)?.endsWith(".qFDiWpzk8cuwQGyH") || effect.slug === "effect-hypnotic-stare") &&
    effect.system.context?.origin?.actor === source.uuid);

async function endStare({item, plan, source, targets, tell}) {
    if (targets.length !== 1) return warn("Choose the creature under this jackal's stare.");
    const target = targets[0], id = target.actor?.uuid;
    const effects = liveStares(target.actor, item.actor);
    if (effects.length !== 1) return warn("No unique active Hypnotic Stare from this jackal. Verify the effect and resolve by hand.");
    if (!await choose("End this jackal's Hypnotic Stare early, after its target's Will save?")) return;
    const still = async () => {
        const now = await current(target,id);
        return now && await current(source,item.actor.uuid) && liveStares(now.actor,item.actor).some(e=>e.id===effects[0].id);
    };
    if (!await still()) return warn("The stare or its participants changed.");
    const roll = await target.actor.getStatistic("will")?.roll({ dc:{value:plan.dc}, item, origin:item.actor, token:target,
        messageMode:"gm", rollMode:"gmroll", skipDialog:true });
    if (!Number.isFinite(roll?.total)) return;
    const degree = ["criticalFailure","failure","success","criticalSuccess"][roll.degreeOfSuccess] ?? degreeFrom(roll.total,roll.dice?.[0]?.total,plan.dc);
    if (!await still()) return warn("The stare changed during the save. Check it by hand.");
    try { await effects[0].delete(); } catch { /* A late hook may throw after removal. */ }
    const kept = liveStares(target.actor,item.actor).some(e=>e.id===effects[0].id);
    const result = ["failure","criticalFailure"].includes(degree) ? "The target forgets the jackal's hostile activities against it." : "The target remembers.";
    await tell(item.actor,source,[result, kept ? "The stare remains. Remove it by hand without repeating the save." : "The stare ended."]);
}

async function control({ item, plan, source, targets, refusal, post }) {
    const command = plan.fieldAction === "command";
    const candidates = targets.filter(t => has(t.actor, command ? "zombie" : "formian"));
    if (candidates.length !== 1 || targets.length > (command ? 2 : 1))
        return warn(command ? "Choose one zombie and optionally its current controller." : "Choose one formian.");
    const target = candidates[0], actor = target.actor, other = targets.find(t => t !== target);
    const controller = other?.actor?.uuid;
    if (actor.uuid === item.actor.uuid || (other && (!other.actor?.isOfType?.("creature") || other.actor.uuid === actor.uuid))) return warn("Choose different creatures.");
    const issue = () => refusal(plan,item.name,source,[target]);
    const problem = issue();
    if (problem) return warn(problem);
    if (command) {
        if (!(level(actor) < level(item.actor))) return warn("Only a lower-level zombie can be commanded.");
        if (!await choose(other ? "Can the lord see this zombie, and is the other creature its current controller?" :
            "Can the lord see this zombie, and is it free from other control? Otherwise also select its controller.")) return;
        if (!other && actor.hasCondition?.("controlled")) return warn("Select the current controller as well.");
        if (!other && has(actor,"mindless")) plan = automatic(plan);
        if (other) {
            const will = a => a.getStatistic("will")?.mod;
            if (![will(actor),will(other.actor)].every(Number.isFinite)) return warn("Check both Will modifiers by hand.");
            if (will(other.actor) > will(actor)) {
                plan = { ...plan, defender: { token:other.uuid, actor:other.actor.uuid },
                    notes: [...plan.notes,"The controller rolls its higher Will save for the zombie."] };
            }
        }
    } else {
        if (!await choose("Does the queen have line of effect to this formian within telepathy range?")) return;
        const willing = await choose("Is the formian willing to be possessed?");
        if (willing == null) return;
        if (willing) plan = automatic(plan);
    }
    if (!await current(source,item.actor.uuid) || !await current(target,actor.uuid) || (other && !await current(other,controller)) || issue())
        return warn("The participants changed. Choose them again.");
    return post({ plan, item, sourceActor:item.actor, sourceToken:source, tokens:[target], gmOnly:true });
}

// (Follow-up audit, Substitute and Death: Bone Missile's 4 HP paid first, read back — no attack on a failed payment; Steal Soul on the dying
// (a save card) or the dead (the GM's ruling, one soul held); Feral Corruption only into an animal.)
// (As recipientRefusal reads it: PF2e's isDead where it says; else 0 Hit Points and neither dying nor unconscious.)
const isDead = actor => typeof actor?.isDead === "boolean" ? actor.isDead : Number(actor?.system?.attributes?.hp?.max) > 0 && Number(actor?.system?.attributes?.hp?.value) <= 0 && !["dying", "unconscious"].some(slug => actor?.hasCondition?.(slug));
const gazes = new Map();
const soulEffects = actor => (actor?.itemTypes?.effect ?? []).filter(e => e.flags?.["pf2e-automatic-ability-resolution"]?.stolenSoul);

async function substitute({ item, plan, source, targets, refusal, post, tell, encounter }) {
    const issue = refusal(plan, item.name, source, targets);
    if (issue) return warn(issue);
    const target = targets[0], id = target.actor?.uuid;
    const again = async () => await current(source, item.actor.uuid) && await current(target, id) && !refusal(plan, item.name, source, targets);
    if (plan.fieldAction === "bone") {
        const hp = () => Number(item.actor.system?.attributes?.hp?.value);
        const before = hp();
        // (Astra's review: the full cost or no attack; the payment read back exactly; a throw after it, the GM's to reconcile.)
        if (!(before >= plan.hpCost)) return warn("It needs " + plan.hpCost + " Hit Points to pay for " + item.name + ".");
        try { await item.actor.update({ "system.attributes.hp.value": before - plan.hpCost }); } catch { /* read back */ }
        const after = hp();
        if (after === before) return warn("Its " + plan.hpCost + " Hit Points weren't paid, so there is no attack.");
        if (after !== before - plan.hpCost) return warn("Its Hit Points went from " + before + " to " + after + ", not " + (before - plan.hpCost) + ". Check them, then resolve the Strike by hand.");
        if (!await again()) return warn("It paid " + plan.hpCost + " HP but the target changed. Resolve the Strike by hand.");
        let made = null;
        try { made = await post({ plan, item, sourceActor: item.actor, sourceToken: source, tokens: [target] }); } catch { /* reconciled below */ }
        if (!made) warn("It paid " + plan.hpCost + " HP. Check chat: if no attack card was posted, resolve the Strike by hand.");
        return made;
    }
    if (plan.fieldAction === "gaze") {
        // Once per turn on each creature, in the queen's own encounter; mental damage only when its aura already affects it (the GM says, for a
        // creature already dazzled). (Astra's review of 93c4edc: the turn and the condition read again after the prompts; this turn's uses
        // recovered from the cards in chat, so a throw or a reload doesn't allow a second.)
        const turnNow = () => { const combat = encounter?.(source) ?? null; return combat?.started ? combat.id + ":" + combat.round + ":" + combat.turn : null; };
        const useKey = item.uuid + "|" + id;
        const usedThisTurn = (now) => now && (gazes.get(useKey) === now || (game.messages?.contents ?? [...(game.messages?.values?.() ?? [])]).some(m => m.flags?.[ID]?.card?.plan?.gazeUse === useKey + "@" + now));
        const now = turnNow();
        if (usedThisTurn(now)) return warn(item.name + ": already used on " + target.name + " this turn.");
        if (!now && !await choose("Has it not used " + item.name + " on " + target.name + " this turn?")) return;
        const dazzled = () => Boolean(target.actor?.hasCondition?.("dazzled"));
        let affected = false;
        if (dazzled()) {
            affected = await choose("Is " + target.name + " dazzled by its " + plan.aura + " aura already?");
            if (affected == null) return;
        }
        if (!await again()) return warn("The participants changed.");
        if (turnNow() !== now || usedThisTurn(now)) return warn("The turn changed or it was already used. Use " + item.name + " again.");
        if (affected && !dazzled()) return warn(target.name + " isn't dazzled now. Use " + item.name + " again.");
        const used = { ...(affected ? { ...plan, resolution: { ...plan.resolution, outcomes: plan.affectedOutcomes } } : plan), ...(now ? { gazeUse: useKey + "@" + now } : {}) };
        if (now) gazes.set(useKey, now);
        let made = null;
        try { made = await post({ plan: used, item, sourceActor: item.actor, sourceToken: source, tokens: [target] }); } catch { /* read back from chat */ }
        const delivered = (game.messages?.contents ?? []).some(m => m.flags?.[ID]?.card?.plan?.gazeUse === useKey + "@" + now);
        if (!made && !(now && delivered)) {
            if (now) gazes.delete(useKey);
            warn(item.name + ": no save card was posted for " + target.name + ". Check chat before using it again.");
        }
        return made;
    }
    if (plan.fieldAction === "feral") {
        if (!has(target.actor, "animal")) return warn("Choose an animal.");
        if (!await choose(plan.question)) return;
        if (!await again()) return warn("The participants changed.");
        return post({ plan, item, sourceActor: item.actor, sourceToken: source, tokens: [target] });
    }
    // Steal Soul.
    if (!isDead(target.actor)) {
        if (!target.actor?.hasCondition?.("dying")) return warn("Choose a dying creature or one that died within the past " + plan.days + " days.");
        return post({ plan, item, sourceActor: item.actor, sourceToken: source, tokens: [target] });
    }
    if (!await choose("Did " + target.name + " die within the past " + plan.days + " days?")) return;
    const held = soulEffects(item.actor);
    if (held.length && !await choose("It already holds " + held.map(e => e.name.replace(/^Imprisoned soul: /, "")).join(", ") + ". Release that soul to take this one?")) return;
    // (Astra's review: still dead as the old soul goes and the new one is taken.)
    if (!await again() || !isDead((await fromUuid(target.uuid).catch(() => null))?.actor)) return warn("The participants changed.");
    for (const old of held) await old.delete().catch(() => null);
    if (soulEffects(item.actor).length) return warn("Its earlier soul is still held. Release it by hand first.");
    // (Astra's review of 93c4edc: checked again once the old soul is gone — the old one's release reported apart.)
    if (!await again() || !isDead((await fromUuid(target.uuid).catch(() => null))?.actor))
        return warn((held.length ? "The earlier soul was released. " : "") + target.name + " changed or isn't dead now: no soul taken.");
    const [effect] = await item.actor.createEmbeddedDocuments("Item", [{ type: "effect", name: "Imprisoned soul: " + target.name, img: item.img,
        system: { duration: { value: -1, unit: "unlimited", expiry: null, sustained: false }, description: { value: "<p>Freed only if this creature is slain. Until then " + target.name + " can't be returned to life short of Wish or Miracle. It can release the soul as a free action (delete this effect).</p>" }, rules: [] },
        flags: { "pf2e-automatic-ability-resolution": { stolenSoul: { actor: id, name: target.name } } } }]).catch(() => []);
    await tell(item.actor, source, [effect ? target.name + "'s soul is imprisoned in " + source.name + "." : "Record " + target.name + "'s imprisoned soul by hand.",
        "Freed only if " + source.name + " is slain. Wish or Miracle only, meanwhile."]);
    return effect ?? null;
}

async function useField(args) {
    const { item, plan, source, targets, refusal, post, tell, around, sameLevel, setCondition, timedCondition } = args;
    const kind = plan.fieldAction;
    if (!source?.parent || source.actor?.uuid !== item.actor.uuid) return warn("Use this from the acting token.");
    if (plan.builtin === "end-stare") return endStare(args);
    if (kind === "command" || kind === "possess") return control(args);
    if (["bone", "soul", "feral", "gaze"].includes(kind)) return substitute(args);
    let tokens = targets;
    if (kind === "toss") {
        if (!await choose("Is the gunner holding a loaded firearm?")) return;
        const p = await pickBurst(source);
        if (!p) return;
        const scene = source.parent, grid = gridOf(scene);
        if (!await current(source,item.actor.uuid) || canvas.scene?.id !== scene.id || scene.dimensions?.sceneRect?.contains?.(p.x,p.y) === false ||
            burstDistance(source,p,grid) > plan.within) return warn("Choose a point within 30 feet on the gunner's scene.");
        tokens = scene.tokens.filter(t => t.actor?.isOfType?.("creature") && !t.actor.isDead && sameLevel(source,t) &&
            burstDistance(t,p,grid) <= plan.targeting.area.value);
    } else if (kind === "calm") {
        if (drained(item.actor) >= 3) return warn("It cannot Project Calm at drained 3 or higher.");
        tokens = around(plan, source);
    } else if (kind === "revel") {
        const witnesses = targets.map(t => t.actor?.uuid);
        if (!await choose("Did its last action reduce a creature to 0 HP? Select only witnesses who do not worship Zagresh, or none if nobody qualifies.")) return;
        if (!await current(source,item.actor.uuid)) return;
        for (const [index, t] of targets.entries()) if (t.actor?.uuid === item.actor.uuid || !t.actor?.isOfType?.("creature") || t.parent?.id !== source.parent.id ||
            !await current(t,witnesses[index])) return warn("Choose only other creatures witnessing the display.");
    } else {
        const victim = tokens[0]?.actor?.uuid;
        if (!await choose(plan.question)) return;
        if (!victim || !await current(tokens[0],victim) || !await current(source,item.actor.uuid)) return warn("The participants changed.");
        const issue = refusal(plan,item.name,source,tokens);
        if (issue) return warn(issue);
    }
    const made = tokens.length ? await post({ plan, item, sourceActor:item.actor, sourceToken:source, tokens }) : null;
    if (tokens.length && !made) return warn("The save card was not posted. Check the ability before continuing.");
    if (!tokens.length) await tell(item.actor,source,["No qualifying creatures in the area."]);
    if (kind === "calm") {
        const value = drained(item.actor) + 1;
        try { await setCondition(item.actor,"drained",value); } catch { /* read back */ }
        if (drained(item.actor) < value) warn("Raise the mentor's drained value by one by hand.");
    }
    if (kind === "revel") {
        const hasEffect = () => item.actor.itemTypes?.effect?.filter(e => e.flags?.["pf2e-automatic-ability-resolution"]?.timedCondition?.ability === item.uuid).length;
        const before = hasEffect();
        try { await timedCondition(item.actor,"quickened",null,{ mode:"fixed", value:1, unit:"rounds", expiry:"turn-end", anchor:"source-turn" },
            { ability:item, source:{ actorUuid:item.actor.uuid, tokenUuid:source.uuid, name:source.name }, plan }); } catch { /* read back */ }
        await tell(item.actor,source,[hasEffect() > before ? "Quickened through the end of its next turn. Strike only." :
            "Check Quickened by hand through the end of its next turn. Strike only."]);
    }
    return made;
}

export function playField(args) {
    return serially("field:" + args.item.actor.uuid, () => useField({ ...args, source:doc(args.source), targets:args.targets.map(doc) }));
}
