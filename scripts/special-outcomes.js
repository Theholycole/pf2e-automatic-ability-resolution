import { degreeFrom } from "../src/live/card.js";
import { serially } from "./serial.js";
import { noteToGM, rechargeWarning, startRecharge } from "./recharge.js";
import { transfer } from "./transfers.js";

const ID = "pf2e-automatic-ability-resolution";
const armed = "darkeningPoison";
const windows = new Map();
export const hasDarkWindow = () => windows.size > 0;
const uses = new Map();
const doc = t => t?.document ?? t;
const warn = line => { ui.notifications.warn(line); return null; };
const key = actor => "darkening:" + actor.uuid;
const held = actor => actor.itemTypes?.action?.find(i => i.flags?.[ID]?.[armed]);
const esc = s => String(s).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
const current = async (t, id) => (await fromUuid(t.uuid).catch(()=>null))?.actor?.uuid === id;
const ask = async (title, question) => {
    try {
        const answer = await foundry.applications.api.DialogV2.confirm({ window:{title}, content:"<p>"+esc(question)+"</p>", rejectClose:true });
        return typeof answer === "boolean" ? answer : null;
    } catch { return null; }
};
const tell = async (source, line) => {
    try { if (await noteToGM(source.actor, source, [esc(line)])) return; } catch { /* GM fallback */ }
    warn(line);
};
export const resultOf = (roll, dc) => ["criticalFailure","failure","success","criticalSuccess"][roll.degreeOfSuccess] ??
    degreeFrom(roll.total, roll.dice?.[0]?.total, dc);
async function charge(item, source, plan) {
    return serially(key(item.actor), async () => {
        if (held(item.actor)) return warn("Darkening Poison is already waiting for damage.");
        const mark = { weapon:plan.weapon, source:source.uuid, at:Date.now() };
        try { await item.setFlag(ID,armed,mark); } catch { /* read back */ }
        if (item.flags?.[ID]?.[armed]?.at !== mark.at) return warn("The poison was not armed. Check the sheet.");
        windows.delete(item.actor.uuid);
        await tell(source, "Darkening Poison waits for the next damaging " + plan.weapon + " Strike.");
        return true;
    });
}

// Register before the async item lookup. A new attack closes the old evidence
// window, but a miss or a fully resisted hit does not spend the charge.
export function darkAttack(message) {
    const src = doc(message.token), actor = src?.actor ?? message.actor;
    if (!actor) return;
    windows.delete(actor.uuid);
    const item = held(actor), mark = item?.flags?.[ID]?.[armed];
    const {context,origin} = message.flags.pf2e;
    if (!mark || src?.uuid !== mark.source || !origin?.uuid || !context.target?.token ||
        !["success","criticalSuccess"].includes(context.outcome)) return;
    const target = src.parent?.tokens?.find(t=>t.uuid===context.target.token);
    if (!target?.actor || (context.target.actor && context.target.actor !== target.actor.uuid)) return;
    windows.set(actor.uuid,{src,actor,item,mark,weapon:origin.uuid,target,victim:target.actor.uuid});
}

export async function darkDamage(origin, speaker, applied, lost, compile, post) {
    for (const [uuid, hit] of windows) {
        if (origin !== hit.weapon || speaker !== hit.target.uuid || applied?.uuid !== hit.victim) continue;
        windows.delete(uuid);
        if (!lost) return;
        const {src,item,mark,actor,target,victim} = hit;
        await serially(key(actor), async () => {
            const weapon = await fromUuid(origin).catch(()=>null);
            if (!["melee","weapon"].includes(weapon?.type) || weapon.actor?.uuid !== uuid ||
                weapon.name.toLowerCase() !== mark.weapon || item.flags?.[ID]?.[armed]?.at !== mark.at) return;
            if (!await current(src,uuid) || !await current(target,victim) || held(actor)?.uuid !== item.uuid) return;
            const plan = compile(item)?.card;
            if (!plan) return;
            try { await item.unsetFlag(ID,armed); } catch { /* read back */ }
            if (item.flags?.[ID]?.[armed]) return warn("Darkening Poison could not be cleared. Resolve Fortitude 16 by hand and clear the charge.");
            try { if (await post({plan:{...plan,special:"dark"},item,sourceActor:actor,sourceToken:src,tokens:[target]})) return; } catch { /* no automatic replay */ }
            await tell(src,"Darkening Poison was spent. Check chat and resolve the missing Fortitude 16 save by hand.");
        });
    }
}

async function melody({item,source,plan,combat,valid}) {
    if (rechargeWarning(item.actor,item.name)) return warn("Drowning Melody is recharging.");
    const input = await foundry.applications.api.DialogV2.wait({
        window:{title:item.name}, rejectClose:false,
        content:'<p>Confirm the target is the merfolk or under its Storm Song and targeted by a spell or auditory effect.</p><label>Effect DC <input name="dc" type="number" min="1" required></label><label>Counteract rank of the effect <input name="rank" type="number" min="1" required></label>',
        buttons:[{action:"roll",label:"Confirm and roll Performance",callback:(_,b)=>[b.form.elements.dc.valueAsNumber,b.form.elements.rank.valueAsNumber]},
            {action:"cancel",label:"Cancel",callback:()=>null}]
    });
    if (!Array.isArray(input) || !input.every(n=>Number.isInteger(n) && n>0) || !await valid()) return null;
    const [dc, rank] = input;
    const own = Math.ceil((item.actor.level ?? item.actor.system.details.level.value)/2);
    const roll = await item.actor.getStatistic("performance")?.roll({dc:{value:dc},item,token:source,skipDialog:true,messageMode:"gm",rollMode:"gmroll"});
    if (!Number.isFinite(roll?.total)) return warn("No Performance result. Resolve the counteract by hand if needed.");
    const degree = resultOf(roll,dc);
    const pass = own + ({criticalFailure:-Infinity,failure:-1,success:1,criticalSuccess:3})[degree] >= rank;
    const rounds = (await new Roll(plan.formula).evaluate()).total;
    try { await startRecharge({actor:item.actor,item,tokenUuid:source.uuid,formula:plan.formula,rounds,encounter:combat}); } catch { /* check below */ }
    await tell(source, "Performance "+roll.total+" vs DC "+dc+", rank "+own+" against "+rank+". "+
        (pass?"Counteracted.":"Not counteracted.")+" Recharge "+rounds+" rounds."+
        (rechargeWarning(item.actor,item.name)?"":" Mark the recharge by hand."));
    return true;
}

async function resolveSpecial(args) {
    const {item,source,plan,targets,post,encounter,refusal,timedCondition,usesThisRound} = args;
    const actor = item.actor, combat = encounter(source);
    const actors = targets.map(t=>t.actor?.uuid);
    const valid = async (paid = null) => {
        if (!await current(source,actor.uuid) || encounter(source)?.id !== combat?.id) return warn("The acting token or encounter changed.");
        for (const [i,t] of targets.entries()) if (!actors[i] || !await current(t,actors[i])) return warn("A participant changed.");
        // A donor reduced to zero has already paid. Still check its identity and the recipient.
        const problem = paid ? refusal({...plan,recipient:{...plan.recipient,count:1}},item.name,source,targets.filter(t=>t.actor!==paid)) : refusal(plan,item.name,source,targets);
        return problem ? warn(problem) : true;
    };
    if (plan.special === "dark") return await current(source,actor.uuid) ? charge(item,source,plan) : warn("The acting token changed.");
    if (!await valid()) return;
    if (plan.special === "melody") return melody({...args,valid,combat});
    if (plan.special === "fate") {
        if (targets.length > 1 || targets.some(t=>!t.actor?.isOfType?.("creature") || t.actor.uuid===actor.uuid))
            return warn("Choose the originating creature only, or clear targets if there is none.");
        if (!await ask(item.name, "Would the Keeper suffer misfortune, slowed or stunned? "+(targets.length?"Confirm the selected creature caused it.":"Confirm there is no originating creature.")) || !await valid()) return;
        try {
            await timedCondition(actor,"quickened",null,{mode:"fixed",value:1,unit:"rounds",expiry:"turn-end",anchor:"source-turn"},
                {ability:item,source:{actorUuid:actor.uuid,tokenUuid:source.uuid,name:source.name},plan});
        } catch { /* check below */ }
        const made = actor.itemTypes.effect.some(e=>e.flags?.[ID]?.timedCondition?.ability===item.uuid);
        await tell(source,"Disrupt the triggering effect. "+(made?"":"Add by hand: ")+"Quickened through the end of the next turn. Fly, Step, Stride or Strike only.");
        if (targets.length) {
            const card = await post({plan:{...plan.card,special:"fate"},item,sourceActor:actor,sourceToken:source,tokens:targets}).catch(()=>null);
            if (!card) warn("Check chat and resolve Ill Omen Will 44 by hand if missing.");
        }
        return true;
    }
    if (plan.special === "mist") {
        const k = item.uuid;
        const count = combat && {key:k,combatId:combat.id,round:combat.round};
        const used = () => count && (usesThisRound(k,combat) || (uses.get(k)?.combatId===combat.id && uses.get(k)?.round===combat.round));
        if (used()) return warn("Bloody Mist was already used this round.");
        if (!await ask(item.name,"Has it drunk blood in the last two rounds?"+(combat?"":" Verify once per round.")) || !await valid() || (count && count.round!==combat.round)) return;
        const made = await post({plan:{...plan.card,special:"mist",useCount:count},item,sourceActor:actor,sourceToken:source,tokens:targets});
        if (made && count) uses.set(k,count);
        return made;
    }
    return transfer({...args,valid,ask,tell,warn,resultOf});
}

export function playSpecial(args) {
    const source = doc(args.source);
    if (!source?.parent || source.actor?.uuid !== args.item.actor.uuid) return warn("Use this ability from the acting token.");
    return serially("special:"+args.item.actor.uuid,()=>resolveSpecial({...args,source,targets:args.targets.map(doc)}));
}
