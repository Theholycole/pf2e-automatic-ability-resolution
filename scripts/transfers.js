import { serially } from "./serial.js";
import { immunityEffect, isImmune } from "../src/live/auras.js";

const ID = "pf2e-automatic-ability-resolution";
const slug = "arcane-absorption";
const hp = a => a.system.attributes.hp;
const immune = (a,source) => isImmune(a.itemTypes.effect.filter(e=>!e.isExpired && !e.system?.expired)
    .map(e=>e.flags?.[ID]), {slug,source:source.uuid});
const devil = a => a.traits?.has("devil") || a.system.traits?.value?.includes("devil");

// Both parties can veto a transfer. A cancelled roll never counts as consent.
async function permits(ctx, token, save) {
    const {item,plan,source,resultOf,tell,warn} = ctx;
    const roll = await token.actor.getStatistic(save)?.roll({token, item, origin:item.actor, dc:{value:plan.dc},
        messageMode:"gm",rollMode:"gmroll",skipDialog:true});
    if (!Number.isFinite(roll?.total)) return warn("No save result. No transfer was made.");
    if (["failure","criticalFailure"].includes(resultOf(roll,plan.dc))) return true;
    await tell(source,token.name+" resisted "+item.name+". No transfer was made.");
    return false;
}
async function setHP(a,value) {
    try { await a.update({"system.attributes.hp.value":value}); } catch { /* verify even after a late error */ }
    return hp(a).value === value;
}
async function borrow(ctx) {
    const {item,source,targets,ask,valid,tell,warn,plan} = ctx;
    const eligible = () => new Set(targets.map(t=>t.actor.uuid)).size===2 &&
        targets.every(t=>t.actor.uuid===item.actor.uuid || devil(t.actor));
    if (!eligible()) return warn("Choose two different devils in the aura. Meliar can be one.");
    const forward = await ask(item.name,"Does "+targets[0].name+" lose HP to heal "+targets[1].name+"? No reverses direction.");
    if (forward == null) return;
    const [from,to] = forward ? targets : [...targets].reverse();
    for (const t of [from,to]) {
        const willing = await ask(item.name,"Is "+t.name+" willing to "+(t===from?"lose":"regain")+" HP?");
        if (willing == null || !await valid() || (!willing && !await permits(ctx,t,"fortitude"))) return;
    }
    if (!await valid() || !eligible()) return;
    const donor = from.actor, receiver = to.actor;
    const before = hp(donor).value, old = hp(receiver).value, amount = Math.min(plan.amount,before);
    const next = Math.min(hp(receiver).max,old+amount);
    if (!(amount>0) || !Number.isFinite(next) || next<old) return warn("Check both creatures' Hit Points before transferring.");
    if (!await setHP(donor,before-amount)) return warn("HP loss was not confirmed. Check the donor. No healing was attempted.");
    if (next>old && (!await valid(donor) || hp(receiver).value!==old || hp(receiver).max<next || !await setHP(receiver,next))) {
        if (hp(receiver).value===old && hp(donor).value===before-amount && await setHP(donor,before))
            return warn("Healing failed. The HP loss was reversed.");
        return tell(source,"Check both HP totals by hand before retrying. Before the transfer they were "+before+" and "+old+".");
    }
    await tell(source,from.name+" lost "+amount+" HP. "+to.name+" regained "+(next-old)+" HP.");
    return true;
}

function slots(actor,limit,donor) {
    const list = [];
    for (const entry of actor.itemTypes.spellcastingEntry ?? []) {
        const s = entry.system;
        if (s.prepared?.value!=="prepared" || s.prepared.flexible || s.tradition?.value!=="arcane") continue;
        for (let rank=1;rank<=limit;rank++) {
            const group = s.slots?.["slot"+rank];
            for (const [index,p] of (group?.prepared ?? []).entries()) {
                if (!p || index>=group.max) continue;
                const spell = actor.items.get(p.id);
                if (donor && (p.expended || spell?.type!=="spell" || spell.isCantrip || spell.baseRank>rank)) continue;
                list.push({actor,entry,rank,index,spell,id:p.id,expended:!!p.expended});
            }
        }
    }
    return list;
}
const prepared = s => s.entry.system.slots?.["slot"+s.rank]?.prepared;
const matches = (s,want=s) => {
    const p = prepared(s)?.[s.index];
    return s.actor.items.get(s.entry.id)===s.entry && !!p && p.id===want.id && !!p.expended===want.expended;
};
async function replace(s,expected,next) {
    if (!matches(s,expected)) return false;
    const list = prepared(s).map(p=>({...p}));
    list[s.index] = {id:next.id,expended:next.expended};
    try { await s.entry.update({["system.slots.slot"+s.rank+".prepared"]:list}); } catch { /* verify */ }
    return matches(s,next);
}
const escape = text => String(text).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
async function pick(pairs) {
    const label = s => escape(s.entry.name)+" #"+(s.index+1)+" ("+escape(s.spell?.name ?? "empty")+")";
    const options = pairs.map(([a,b],i)=>'<option value="'+i+'">Rank '+a.rank+' — '+label(a)+' → '+label(b)+'</option>');
    const n = await foundry.applications.api.DialogV2.wait({window:{title:"Arcane Absorption"},rejectClose:false,
        content:'<p>Expend the first slot and replace the second preparation.</p><select name="pair">'+options.join("")+'</select>',
        buttons:[{action:"take",label:"Transfer",callback:(_,b)=>Number(b.form.elements.pair.value)},
            {action:"cancel",label:"Cancel",callback:()=>null}]});
    return Number.isInteger(n) ? pairs[n] : null;
}
async function absorb(ctx) {
    const {item,source,targets:[target],ask,valid,tell,warn,plan} = ctx;
    const a = target.actor, b = item.actor;
    const ready = () => a.uuid!==b.uuid && a.hasCondition("stupefied") && !immune(a,b);
    if (!ready()) return warn("Choose another stupefied creature without immunity to Arcane Absorption.");
    const willing = await ask(item.name,"Is "+target.name+" willing to surrender a prepared spell?");
    if (willing == null) return;
    const eligible = () => ready() && (willing || a.hasCondition("immobilized") || a.hasCondition("unconscious"));
    if (!eligible()) return warn("An unwilling creature must be immobilized or unconscious.");
    const dest = slots(b,plan.maxRank,false);
    const pairs = slots(a,plan.maxRank,true).flatMap(s=>dest.filter(d=>s.rank===d.rank).map(d=>[s,d]));
    if (!pairs.length) return warn("No available prepared arcane spell with a matching rank 1–8 slot.");
    const pair = await pick(pairs);
    if (!pair) return;
    const [s,d] = pair;
    const unchanged = async () => await valid() && eligible() && matches(s) && matches(d) &&
        slots(a,plan.maxRank,true).some(x=>x.entry===s.entry && x.index===s.index && x.rank===s.rank && x.spell===s.spell) &&
        slots(b,plan.maxRank,false).some(x=>x.entry===d.entry && x.index===d.index && x.rank===d.rank);
    if (!await unchanged()) return warn("The participants or preparations changed.");
    if (!willing && (!await permits(ctx,target,"will") || !await unchanged())) return;
    const copy = s.spell.toObject();
    for (const k of ["_id","folder","ownership","_stats"]) delete copy[k];
    copy.system.location = {value:d.entry.id,heightenedLevel:s.rank};
    const tag = foundry.utils.randomID();
    copy.flags = {[ID]:{absorbed:tag}};
    try { await b.createEmbeddedDocuments("Item",[copy]); } catch { /* find a late creation */ }
    const made = b.itemTypes.spell.find(i=>i.flags?.[ID]?.absorbed===tag);
    if (!made) return warn("No copy was created. No slot was changed.");
    const spent = {id:s.id,expended:true}, filled = {id:made.id,expended:false};
    const abort = async () => {
        if (matches(d)) try { await made.delete(); } catch { /* verify */ }
        return warn("Transfer stopped. Check both prepared slots."+(b.items.has(made.id)?" Check the new spell copy too.":""));
    };
    if (!await unchanged() || !await replace(s,s,spent)) return abort();
    if (!await valid() || !eligible() || !matches(s,spent) || !await replace(d,d,filled)) {
        if (matches(d)) await replace(s,spent,s);
        return abort();
    }
    const effect = immunityEffect(ID,{against:"source",duration:{value:plan.hours,unit:"hours"}},
        {ability:{slug,name:item.name},source:{actorUuid:b.uuid,name:source.name},time:{worldTime:game.time.worldTime}});
    try { await a.createEmbeddedDocuments("Item",[effect]); } catch { /* read back */ }
    await tell(source,target.name+" expended "+s.spell.name+". "+source.name+" prepared it at rank "+s.rank+
        (d.spell?" in place of "+d.spell.name:"")+". "+(immune(a,b)?"Immune for 24 hours.":"Mark 24-hour immunity by hand."));
    return true;
}

// Two different casters can draw on the same creature.
export const transfer = ctx => serially("aar-transfers",()=>ctx.plan.special==="borrow" ? borrow(ctx) : absorb(ctx));
