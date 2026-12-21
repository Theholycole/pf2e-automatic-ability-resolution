import { serially } from "./serial.js";
import { linkedDamage } from "./linked.js";
import { noteToGM } from "./recharge.js";

const ID = "pf2e-automatic-ability-resolution";
const warn = text => ui.notifications.warn(text);
const blocked = text => { throw Object.assign(new Error(text),{blocked:true}); };
const escape = text => String(text).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
const read = async (uuid,actor) => {
    const token = await fromUuid(uuid).catch(()=>null);
    return token?.actor?.uuid === actor ? token : null;
};

// The attacked token stays the only target. The origin is a separate choice,
// including the deepmouth itself. The GM knows which creatures bear the rune.
function eligible(source, origin, victim, plan, refusal) {
    const check = (from,to,within,living) => refusal({recipient:{count:1,within,living}},"Devourer's Dictum",from,[to]);
    return source && origin && victim && origin.actor?.uuid !== victim.actor?.uuid &&
        source.actor?.uuid !== victim.actor?.uuid && !check(source,origin,plan.dictum.range,true) &&
        !check(origin,victim,plan.dictum.reach,false);
}
export async function validDictum(plan,refusal) {
    const {maker,rune,foe} = plan.originPick;
    const [source,origin,victim] = await Promise.all([maker,rune,foe].map(t=>read(t.token,t.actor)));
    return eligible(source,origin,victim,plan,refusal);
}
export async function chooseDictum(plan, source, victim, refusal) {
    const candidates = [...source.parent.tokens].filter(t=>eligible(source,t,victim,plan,refusal));
    if (!candidates.length) return warn("No living origin in range can reach that target.");
    const mark = t => ({token:t.uuid,actor:t.actor.uuid});
    const maker = mark(source), foe = mark(victim), origins = candidates.map(mark);
    const options = candidates.map((t,i)=>'<option value="'+i+'">'+escape(t.name)+' ('+t.x+', '+t.y+')</option>').join("");
    const index = await foundry.applications.api.DialogV2.wait({
        window:{title:"Devourer's Dictum"}, rejectClose:false,
        content:'<p>Confirm a living scalescribed creature as the origin. It triggers reactions as the attacker.</p><select name="origin">'+options+'</select>',
        buttons:[{action:"choose",label:"Confirm scalescript",callback:(_,b)=>Number(b.form.elements.origin.value)},
            {action:"cancel",label:"Cancel",callback:()=>null}]
    });
    if (!Number.isInteger(index) || !origins[index]) return null;
    const next = {...plan,originPick:{maker,rune:origins[index],foe}};
    if (!await validDictum(next,refusal)) return warn("The origin, attacker or target changed. No Strike was armed.");
    return {...next,originName:escape(candidates[index].name)};
}

const active = actor => actor.itemTypes.effect.filter(e=>e.flags?.[ID]?.bond && !e.isExpired &&
    !e.system?.expired && !e.remainingDuration?.expired);
async function pair(state) {
    const row = state.targets[0];
    const a = await read(state.source.tokenUuid,state.source.actorUuid);
    const b = await read(row.tokenUuid,row.actorUuid);
    if (!a || !b || a.actor.uuid===b.actor.uuid) blocked("A participant in Parasitic Bond is missing or changed.");
    return [a,b];
}
export function bindParasite(state,encounterOf) {
    return serially("bond:"+state.source.actorUuid,async()=>{
        const [source] = await pair(state);
        const actor = source.actor;
        if (active(actor).length) blocked("Parasitic Bond is already active.");
        const combat = encounterOf(source);
        const start = state.plan.bondStart;
        if (!start || (combat?.id ?? null)!==start.combat || game.time.worldTime-start.at>6)
            blocked("The encounter or duration changed. Check the remaining bond by hand.");
        const id = state.applicationId;
        if (!id) blocked("No application identifier for Parasitic Bond.");
        const data = {
            name:"Parasitic Bond", type:"effect", img:"icons/svg/blood.svg", flags:{[ID]:{bond:id}},
            system:{ duration:{value:1,unit:"rounds",expiry:"turn-end",sustained:false},
                start:{value:start.at,initiative:start.initiative},
                description:{value:"Use Split damage on the original card instead of applying damage normally. The bond ends at the end of Iverri's next turn."},
                rules:[] }
        };
        try { await actor.createEmbeddedDocuments("Item",[data]); } catch { /* verify late writes */ }
        if (!active(actor).some(e=>e.flags[ID].bond===id)) blocked("The bond was not recorded. Split the damage by hand.");
        state.bondActive = true;
        return "Bond active. Use Split damage here instead of applying damage normally.";
    });
}

// Use the post-defense amount supplied by the GM. Changing the original roll
// before IWR would also halve damage that a resistance should have prevented.
const busy = new Set();
export async function splitBond(state) {
    if (!state?.bondActive || state.status!=="applied" || state.plan?.previous!=="bond" || !state.applicationId) return;
    const key = state.source.actorUuid;
    if (busy.has(key)) return;
    busy.add(key);
    try {
        const current = async () => {
            const tokens = await pair(state);
            if (!active(tokens[0].actor).some(e=>e.flags[ID].bond===state.applicationId)) blocked("That bond is no longer active.");
            return tokens;
        };
        await current();
        const amount = await foundry.applications.api.DialogV2.wait({window:{title:"Parasitic Bond"},rejectClose:false,
            content:'<label>New HP damage after Iverri’s defenses. Do not also apply the original damage.<input name="damage" type="number" min="1" required></label>',
            buttons:[{action:"split",label:"Apply both shares",callback:(_,b)=>b.form.elements.damage.valueAsNumber},
                {action:"cancel",label:"Cancel",callback:()=>null}]});
        if (!Number.isSafeInteger(amount) || amount<1) return;
        const [a,b] = await current();
        const half = Math.floor(amount/2);
        const lines = [];
        for (const [token,share] of [[a,half],[b,amount-half]]) {
            if (!share) continue;
            let receipt;
            try {
                const live = await read(token.uuid,token.actor.uuid);
                if (live && live.actor.uuid===(token===a ? state.source.actorUuid : state.targets[0].actorUuid))
                    receipt = await linkedDamage(live.actor,{damage:share,token:live,final:true,skipIWR:true});
            } catch { /* Never replay a partial write. */ }
            lines.push((token===a?"Iverri":"Bound creature")+" — "+share+(receipt?.lost===share?" applied.":" intended. Check HP by hand. Do not repeat the split."));
        }
        try { if (await noteToGM(a.actor,a,lines)) return true; } catch { /* private fallback */ }
        warn(lines.join(" "));
    } finally { busy.delete(key); }
}
