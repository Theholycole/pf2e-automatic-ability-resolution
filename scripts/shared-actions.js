import { serially } from "./serial.js";
import { zoneRegion } from "../src/live/zones.js";
import { immunityEffect } from "../src/live/auras.js";

const ID = "pf2e-automatic-ability-resolution";
const active = () => game.user.isGM && (game.users.activeGM?.isSelf ?? true);
const warn = text => ui.notifications.warn(text);
const blocked = text => { throw Object.assign(new Error(text), { blocked: true }); };
const effects = actor => actor?.itemTypes?.effect ?? [];
const info = effect => effect?.flags?.[ID]?.shared;
const expired = effect => effect.isExpired || effect.system?.expired || effect.remainingDuration?.expired;
const safe = text => String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const doc = t => t.document ?? t;

export async function chooseSkill(skills) {
    const selected = await foundry.applications.api.DialogV2.prompt({
        window: { title: "Courteous Causerie" }, rejectClose: false,
        content: '<label>Skill <select name="skill">' + skills.map(s => "<option>" + s + "</option>").join("") + "</select></label>",
        ok: { label: "Use this skill", callback: (_, button) => button.form.elements.skill.value }
    });
    return skills.includes(selected) ? selected : null;
}

// A fixed emanation at the Strike's position. No attachment, trigger script or duration.
export async function crackedGround(source, item, area, confirm) {
    const token = doc(source), scene = token.parent;
    const zone = { area, terrain: [{ movement: ["walk"], difficulty: 2 }] };
    const { data } = zoneRegion({ name: item.name, zone, token, grid: scene.grid, moduleId: ID, flags: {} });
    delete data.attachment;
    data.flags = { [ID]: { crackedGround: true } };
    data.behaviors = data.behaviors.filter(b => b.type === "modifyMovementCost");
    const level = token.level?.id ?? token.level;
    if (level) data.levels = [level];
    const grid = canvas.scene?.id === scene.id && canvas.interface?.grid;
    const key = "aar-cracks-" + token.id;
    const { size, distance } = scene.grid;
    const steps = Math.floor(area.value / distance);
    try {
        if (grid?.highlightPosition && size > 0 && Number.isFinite(steps)) {
            grid.addHighlightLayer(key);
            for (let i = -steps; i < token.width + steps; i++) for (let j = -steps; j < token.height + steps; j++) {
                const x = Math.max(0, -i, i + 1 - token.width), y = Math.max(0, -j, j + 1 - token.height);
                if (Math.max(x,y) + Math.floor(Math.min(x,y)/2) <= steps)
                    grid.highlightPosition(key, { x: token.x + i * size, y: token.y + j * size, color: 0xab8050 });
            }
        }
        if (!await confirm(item.name, "Create fixed difficult terrain within " + area.value + " feet of the Strike, regardless of the check?")) return;
        const made = await scene.createEmbeddedDocuments("Region", [data]);
        if (!made?.length) warn("Mark the difficult terrain by hand.");
    } catch { warn("Check the scene for difficult terrain before placing it by hand."); }
    finally { grid?.destroyHighlightLayer?.(key); }
}

const talkImmune = { against: "all", duration: { value: 1, unit: "hours" } };
const talkSlug = "courteous-causerie";
export async function fascinationEnded(effect, removed = false) {
    const link = info(effect);
    if (!active() || link?.kind !== "talk" || (!removed && !expired(effect))) return;
    const actor = effect.actor ?? effect.parent;
    if (!actor) return;
    await serially("causerie:" + actor.uuid, async () => {
        if (info(effect)?.ended) return;
        if (effects(actor).some(e => !expired(e) && e.flags?.[ID]?.immunity?.slug === talkSlug)) {
            if (!removed) await effect.update({ ["flags." + ID + ".shared.ended"]: true });
            return;
        }
        const data = immunityEffect(ID, talkImmune, { ability: { name: "Courteous Causerie", slug: talkSlug },
            source: {}, time: { worldTime: game.time.worldTime } });
        try { await actor.createEmbeddedDocuments("Item", [data]); } catch { /* Check below. */ }
        if (!effects(actor).some(e => !expired(e) && e.flags?.[ID]?.immunity?.slug === talkSlug))
            return warn("Fascination ended. Mark one hour of immunity by hand.");
        if (!removed) await effect.update({ ["flags." + ID + ".shared.ended"]: true });
    });
}

async function controls(effect, host) {
    const link = info(effect);
    const buttons = link.kind === "talk" ? '<button data-aar-link="sustain">Sustain fascination</button>'
        : (link.enemy ? '<button data-aar-link="realign">Realign (one concentrate action)</button>' : "") +
            '<button data-aar-link="dismiss">Dismiss alignment</button>';
    try {
        if (await ChatMessage.create({ speaker: { alias: "GM" }, whisper: game.users.filter(u => u.isGM).map(u => u.id),
            flags: { [ID]: { sharedControl: { actor: host.actor.uuid, effect: effect.id } } },
            content: "<p>" + safe(effect.name) + " — " + safe(host.name) + "</p>" + buttons })) return;
    } catch { /* The effect itself is already in place. */ }
    warn("Manage the effect by hand. Its controls could not be posted.");
}

async function create(actor, data) {
    const [made] = await actor.createEmbeddedDocuments("Item", [data]) ?? [];
    if (!made || !effects(actor).some(e => e.id === made.id)) blocked("The effect was not created. Resolve it by hand.");
    return made;
}

async function remove(effect) {
    const actor = effect.actor ?? effect.parent;
    try { await effect.delete(); } catch { /* Verify. */ }
    if (effects(actor).some(e => e.id === effect.id)) blocked("Remove " + effect.name + " by hand.");
}

export async function sharedEffect(state, target, enemyOf) {
    const { plan, source } = state;
    const talk = plan.sharedAction === "talk";
    return serially((talk ? "causerie:" + target.actorUuid : "stars:" + source.actorUuid), async () => {
        const holder = await fromUuid(source.tokenUuid);
        const host = await fromUuid(target.tokenUuid);
        if (holder?.actor?.uuid !== source.actorUuid || host?.actor?.uuid !== target.actorUuid) blocked("The source or recipient changed.");
        const caster = holder.actor, actor = host.actor;
        const enemy = enemyOf(holder, host);
        const link = { kind: plan.sharedAction, caster: caster.uuid, source: holder.uuid, target: host.uuid, enemy };
        let rules;
        if (talk) {
            if (effects(actor).some(e => !expired(e) && (info(e)?.kind === "talk" || e.flags?.[ID]?.immunity?.slug === talkSlug)))
                blocked("Already fascinated by or immune to Courteous Causerie.");
            link.use = plan.talkUse;
            link.last = turnOf(link.source)?.key ?? null;
            rules = [{ key: "GrantItem", uuid: plan.fascinate, allowDuplicate: true, onDeleteActions: { granter: "cascade", grantee: "cascade" } }];
        } else {
            if (!enemy && actor.uuid !== caster.uuid && !(caster.isAllyOf?.(actor) ?? (caster.alliance && caster.alliance === actor.alliance)))
                blocked("Choose an ally or an enemy.");
            link.dc = plan.stars.dc;
            // The pack's companion effect grants the attacker +4 circumstance damage.
            rules = enemy ? [{ key: "EphemeralEffect", affects: "origin", selectors: ["damage"],
                uuid: "Compendium.pf2e.bestiary-effects.Item.BXFP2EC8HIVZ7h9r" }]
                : [{ key: "FlatModifier", selector: "ac", type: "circumstance", value: plan.stars.ac }];
        }
        const previous = !talk && caster.getFlag(ID, "alignment");
        const old = previous && await fromUuid(previous);
        if (previous && !old) {
            const oldActor = await fromUuid(previous.split(".Item.")[0]);
            if (!oldActor) blocked("Check the previous alignment before replacing it.");
        }
        const made = await create(actor, { type: "effect", name: state.ability.name, img: "icons/svg/aura.svg",
            flags: { [ID]: { shared: link } }, system: { rules, duration: { value: 1, unit: talk ? "rounds" : "minutes", expiry: talk ? "turn-end" : "turn-start", sustained: talk } } });
        if (!talk) {
            try { await caster.setFlag(ID, "alignment", made.uuid); } catch { /* Read back. */ }
            if (caster.getFlag(ID, "alignment") !== made.uuid) {
                await remove(made);
                blocked("The new alignment could not be recorded. The earlier one stands.");
            }
            if (info(old)?.caster === caster.uuid && info(old).kind === "stars") {
                try { await remove(old); }
                catch (error) {
                    await caster.setFlag(ID, "alignment", previous).catch(() => null);
                    await remove(made);
                    blocked("The prior alignment could not be removed. Check both creatures by hand.");
                }
            }
        }
        await controls(made, host);
        return talk ? "Fascinated for one round." : enemy ? "Other creatures gain +4 circumstance damage against this enemy." : "+2 circumstance AC for one minute.";
    });
}

function turnOf(source) {
    const combat = [...(game.combats ?? [])].find(c => c.started && [...c.combatants].some(m => m.token?.uuid === source));
    return combat ? { key: combat.id + ":" + combat.round, own: combat.combatant?.token?.uuid === source } : null;
}

export async function manageShared(flag, action) {
    if (!active()) return warn("Use this on the active GM's client.");
    const actor = await fromUuid(flag.actor);
    const effect = effects(actor).find(e => e.id === flag.effect);
    const link = info(effect);
    if (!link) return warn("The effect has ended.");
    return serially("shared-controls:" + link.caster, async () => {
        if (!effects(actor).includes(effect) || expired(effect)) return warn("The effect has ended.");
        if (link.kind === "talk" && action === "sustain") {
            const turn = turnOf(link.source);
            if (turn && !turn.own) return warn("Sustain on the kylix's turn.");
            for (const uuid of link.use.actors) {
                const patient = await fromUuid(uuid);
                const held = effects(patient).find(e => info(e)?.use?.id === link.use.id && !expired(e));
                if (!held) continue;
                const rounds = held.system.duration.value;
                if (rounds >= 10 || (turn && info(held).last === turn.key)) continue;
                await held.update({ "system.duration.value": rounds + 1, ["flags." + ID + ".shared.last"]: turn?.key ?? null });
                if (held.system.duration.value !== rounds + 1) warn("Check the remaining fascination duration.");
            }
            return;
        }
        if (link.kind !== "stars") return;
        if (action === "realign" && link.enemy) {
            const turn = turnOf(link.target);
            if (turn && !turn.own) return warn("Realign on this creature's turn.");
            const roll = await actor.getStatistic("will").roll({ dc: { value: link.dc }, extraRollOptions: ["action:trait:concentrate"], messageMode: "gm", rollMode: "gmroll" });
            if (![2,3].includes(roll?.options?.degreeOfSuccess)) return;
        } else if (action !== "dismiss") return;
        if (effects(actor).includes(effect)) await remove(effect);
    });
}

export function setUpShared() {
    const tracked = new Map();
    const track = e => { if (info(e)?.kind === "talk" && !info(e).ended) tracked.set(e.uuid,e); };
    const check = () => {
        if (!active()) return;
        for (const [uuid,e] of tracked) {
            if (info(e)?.ended) tracked.delete(uuid);
            else if (expired(e)) fascinationEnded(e).catch(error => warn(error.message));
        }
    };
    const scan = () => {
        for (const actor of game.actors ?? []) effects(actor).forEach(track);
        for (const scene of game.scenes ?? []) for (const t of scene.tokens ?? []) if (!t.actorLink) effects(t.actor).forEach(track);
        check();
    };
    if (game.ready) scan();
    else Hooks.on("ready", scan);
    Hooks.on("createItem", track);
    Hooks.on("deleteItem", effect => {
        if (info(effect)?.kind !== "talk") return;
        tracked.delete(effect.uuid);
        fascinationEnded(effect,true).catch(error => warn(error.message));
    });
    Hooks.on("updateWorldTime", check);
    Hooks.on("updateItem", effect => { if (info(effect)?.kind === "talk") check(); });
    Hooks.on("updateCombat", check);
    Hooks.on("renderChatMessageHTML", (message,html) => {
        const flag = message.flags?.[ID]?.sharedControl;
        if (!flag || !message.author?.isGM) return;
        for (const button of html.querySelectorAll?.("[data-aar-link]") ?? []) {
            if (button.dataset.wired) continue;
            button.dataset.wired = "1";
            button.addEventListener("click", () => manageShared(flag,button.dataset.aarLink).catch(error => warn(error.message)));
        }
    });
}
