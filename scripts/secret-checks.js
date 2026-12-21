import { degreeFrom } from "../src/live/card.js";
import { serially } from "./serial.js";

const ID = "pf2e-automatic-ability-resolution";
const recent = new Map();
const warn = text => ui.notifications.warn(text);
const escape = text => String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

async function tell(text) {
    const whisper = ChatMessage.getWhisperRecipients("GM").map(u => u.id);
    if (whisper.length) {
        try {
            if (await ChatMessage.create({ speaker: { alias: "GM" }, whisper, content: escape(text) })) return;
        } catch { /* Keep the fallback on the active GM's screen. */ }
    }
    warn(text);
}

async function ask(title, text, yes, no) {
    try {
        return await foundry.applications.api.DialogV2.confirm({
            window: { title }, content: "<p>" + escape(text) + "</p>", rejectClose: true,
            yes: { label: yes }, no: { label: no }
        });
    } catch { return null; }
}

const dc = (actor, slug) => actor.getStatistic(slug)?.dc?.value;
async function check(actor, slug, value, params = {}) {
    const statistic = actor.getStatistic(slug);
    if (!statistic?.roll || !Number.isFinite(value)) {
        warn("Missing " + slug + " or its DC. Roll privately by hand.");
        return null;
    }
    const roll = await statistic.roll({ dc: { value }, messageMode: "gm", rollMode: "gmroll", skipDialog: true, ...params });
    return Number.isFinite(roll?.total) ? roll : null;
}

async function present(row) {
    const token = await fromUuid(row.uuid).catch(() => null);
    if (token?.actor?.uuid === row.actor.uuid) {
        row.token = token;
        row.actor = token.actor;
        return true;
    }
    warn(row.name + " is gone or changed. Choose the creature again.");
    return false;
}

async function mimic(item, plan, rows, token) {
    if (!rows.length) return warn("Choose the listeners.");
    const answers = await ask(item.name, "Has it listened to the creature being imitated for at least 10 minutes in the last 24 hours?", "Yes (+4)", "No");
    if (answers == null) return;
    const actor = item.actor;
    const preset = ["all", "deception", "skill-check"].some(domain => actor.rollOptions?.[domain]?.["sound-mimicry"]);
    if (!answers && preset) return warn("Turn off Sound Mimicry on the sheet before rolling without the bonus.");
    const options = answers && plan.native ? { extraRollOptions: ["sound-mimicry"] }
        : answers ? { modifiers: [new game.pf2e.Modifier({ label: item.name, modifier: 4, type: "untyped" })] } : {};
    for (const row of rows) {
        if (!await present(row)) return;
        row.dc = dc(row.actor, "will");
        if (!Number.isFinite(row.dc)) return warn("Missing Will DC for " + row.name + ".");
    }
    // One deception roll, even when several listeners have different Will DCs.
    const roll = await check(actor, "deception", rows[0].dc, { token, ...options });
    if (!roll) return;
    const natural = roll.dice?.[0]?.total;
    const results = rows.map(row => row.name + " — " + degreeFrom(roll.total, natural, row.dc).replace(/([A-Z])/g, " $1").toLowerCase());
    return tell("Sound Mimicry. " + results.join(". ") + ". Known languages only. It can imitate sounds and voice commands, but cannot duplicate spells or voice abilities.");
}

async function sizeUp(item, plan, rows, token) {
    if (rows.length !== 1) return warn("Choose one creature it can see.");
    const [row] = rows;
    const actor = item.actor;
    const now = () => game.time.worldTime;
    const uses = [...(actor.getFlag(ID, "sizedUp") ?? []), ...(recent.get(actor.uuid) ?? [])].filter(use => use.until > now());
    if (uses.some(use => use.target === row.actor.uuid)) return warn("It already sized up " + row.name + " in the last day.");
    if (!await ask(item.name, "Can it see " + row.name + "?", "Yes", "Cancel") || !await present(row)) return;
    const value = Math.max(dc(row.actor, "deception") ?? NaN, dc(row.actor, "will") ?? NaN);
    const roll = await check(actor, "perception", value, { token });
    if (!roll) return;
    const use = { target: row.actor.uuid, until: now() + plan.seconds };
    const entries = [...new Map([...uses, use].map(u => [u.target, u])).values()];
    recent.set(actor.uuid, entries);
    try { await actor.setFlag(ID, "sizedUp", entries); } catch { /* Check the stored flag even after a late error. */ }
    if (!actor.getFlag(ID, "sizedUp")?.some(u => u.target === use.target && u.until === use.until))
        warn("Size Up rolled. Track its one-day limit by hand after a reload.");
    const degree = roll.options?.degreeOfSuccess;
    const success = Number.isInteger(degree) ? degree >= 2 : ["success", "criticalSuccess"].includes(degreeFrom(roll.total, roll.dice?.[0]?.total, value));
    return tell(success ? "Size Up succeeded. Choose a notable detail about " + row.name + " as for Recall Knowledge." : "Size Up failed. No detail is learned.");
}

async function ruse(item, plan, rows) {
    const actor = item.actor;
    if (plan.below && !(actor.system.attributes.hp.value < plan.below)) return warn("Feign Death requires fewer than " + plan.below + " HP.");
    if (!actor.hasCondition(plan.condition)) {
        try { await actor.increaseCondition(plan.condition); } catch { /* Verify below. */ }
        if (!actor.hasCondition(plan.condition)) return warn("Could not add " + plan.condition + ". Check the reaction by hand.");
    }
    await tell(plan.below ? "It feigns death. Any action requiring more than its mind ends the ruse. Remove off-guard then if nothing else gives it."
        : "After taking damage it falls prone and announces its death. Only suspicious observers who Seek should roll.");
    for (const row of rows) {
        const seek = !plan.below || await ask(item.name, "How does " + row.name + " investigate? Close to skip.", "Seek", "Recall Knowledge (Medicine)");
        if (seek == null || !await present(row)) continue;
        const action = seek ? "seek" : "recall-knowledge";
        const value = plan.below ? (seek ? plan.seek : plan.medicine) : dc(actor, "performance");
        await check(row.actor, seek ? "perception" : "medicine", value, { token: row.token, action, extraRollOptions: ["action:" + action] });
    }
}

export function playSecret(item, plan, targets, sourceToken) {
    const token = sourceToken?.document ?? sourceToken;
    if (!game.user.isGM) return;
    const actor = item.actor;
    const rows = new Map();
    for (const target of targets) {
        const { uuid, name, actor: creature } = target.document ?? target;
        if (!creature?.isOfType("creature") || creature.uuid === actor.uuid) return warn("Choose another creature.");
        if (!rows.has(creature.uuid)) rows.set(creature.uuid, { uuid, name, actor: creature });
    }
    const chosen = [...rows.values()];
    return serially("secret:" + actor.uuid, () => {
        if (plan.kind === "mimic") return mimic(item, plan, chosen, token);
        if (plan.kind === "size-up") return sizeUp(item, plan, chosen, token);
        return ruse(item, plan, chosen);
    });
}
