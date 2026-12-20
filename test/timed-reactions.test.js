// (Recheck 97, from Astra's four.mjs and hour.mjs) The timed NPC reactions the module pays: the installed Dogged Persistence, Putrid Evanescence
// (both), Twist Fate and Avatar's Resistance, compiled from their pack text. Each spends once and returns after its time, not a second before; a
// missing ability refuses with nothing done; a GM's count change voids the module's timer even when removing its flag fails.
import test from "node:test";
import assert from "node:assert/strict";
const warned = [];
const asked = [];
const ID = "pf2e-automatic-ability-resolution";
const posted = [];
const users = [{ id: "gm", isGM: true }, { id: "player", isGM: false }];
const heroActor = { uuid: "Actor.hero", testUserPermission: (user) => user.id === "player" };
Object.assign(globalThis, {
    Hooks: { on() {}, callAll() {} },
    ui: { notifications: { error() {}, warn: (text) => warned.push(text) } },
    game: { user: users[0], users: Object.assign(users, { activeGM: users[0] }), modules: { get: () => null }, messages: new Map() },
    document: { getElementById: () => true, querySelectorAll: () => [] },
    ChatMessage: { getSpeaker: ({token}) => ({alias:token.name}), create: async (data) => { posted.push(data); return { id: `m${posted.length}`, ...data }; } },
    fromUuidSync: (uuid) => (uuid === "Actor.hero" ? heroActor : null),
    fromUuid: async () => null
});
const live = await import("../scripts/live.js");
import fs from 'node:fs'
const {compileAbility}=await import('../src/compiler/index.js')
const {resolveSave}=await import('../../pf2e-resolution-core/src/families/save.js')
game.modules.get=()=>({api:{registry:{resolve:resolveSave}}})
users[0].isSelf=true;game.time={worldTime:100}
ChatMessage.getWhisperRecipients=()=>[users[0]]
ChatMessage.getSpeaker=({actor})=>({alias:actor.name})
ChatMessage.create=async data=>{const m={id:"m"+posted.length,...data,getFlag(id,k){return this.flags[id][k]},async update(d){if(d.content)this.content=d.content;if(d['flags.'+ID+'.card'])this.flags[ID].card=d['flags.'+ID+'.card'];return this}};posted.push(m);game.messages.set(m.id,m);return m}
let ok,rolls=0
globalThis.Roll=class {constructor(f){this.f=f} async evaluate(){rolls++;const m=/(\d+)d\d+(?:\s*\+\s*(\d+))?/.exec(this.f);return {total:this.f==="2"?2:m?Number(m[1])*3+Number(m[2]??0):3}}}
globalThis.CONFIG={Dice:{rolls:[class DamageRoll{constructor(f){this.formula=f}async evaluate(){rolls++;return this}async toMessage(d,o){console.log('heal roll',this.formula,d,o)}}]}}
globalThis.foundry={utils:{deepClone:structuredClone},applications:{api:{DialogV2:{confirm:async d=>{asked.push(d.content);return ok}}}}}
const scene={uuid:'Scene.test',grid:{size:100,distance:5}}
function token(name,x){
 const hp={value:1,max:50};const effect=[]
 const actor={uuid:'Actor.'+name,name,system:{attributes:{hp}},itemTypes:{condition:[],effect},statuses:new Set(),async update(p){hp.value=p['system.attributes.hp.value']},async createEmbeddedDocuments(k,es){effect.push(...es);return es}}
 actor.isOfType=k=>k==='creature';return {id:name,uuid:'Token.'+name,name,parent:scene,x,y:0,width:1,height:1,elevation:0,actor}
}
const src=token('Guardian',0),ally=token('Ally',100),far=token('Far',1200)
scene.tokens=[src,ally,far];globalThis.canvas={scene}
globalThis.fromUuid=async u=>[...scene.tokens,...scene.tokens.map(t=>t.actor)].find(t=>t.uuid===u)
const clean=m=>m.content.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim()
const free=token('Free',100)
scene.tokens.push(free)
let hits=[]
for(const t of scene.tokens){
 t.actor.applyDamage=async o=>hits.push([t.name,o.damage.formula])
 t.actor.system.traits={size:{value:'huge'}}
 t.actor.hasCondition=slug=>t.actor.itemTypes.condition.some(c=>c.slug===slug)
}
game.user.targets=new Set([ally])
game.pf2e={ConditionManager:{getCondition:slug=>({name:slug,uuid:"Compendium."+slug,system:{},img:"img"})}}
src.actor.type="npc";src.actor.items=[];src.actor.itemTypes.action=[]
src.disposition=free.disposition=-1;ally.disposition=1;free.x=-100
for(const t of scene.tokens)t.actor.applyDamage=async o=>hits.push([t.name,o.damage.formula,[...(o.rollOptions??[])]])
const orig=globalThis.fromUuid
async function post(id,list){
 posted.length=0;hits=[]
 await live.playAbility(...itemFor(id),src,list)
 return posted.find(m=>m.flags?.[ID]?.card)
}
const apply=async m=>{await live.asGM(m,'apply');console.log(clean(m).slice(-210))}
const rx=await import('../scripts/reactions.js')
globalThis.Roll=class{constructor(f){this.f=f}async evaluate(){return {total:this.f==="1d4"?4:Number.parseInt(this.f)||3}}}
const turns=scene.tokens.map(t=>({tokenId:t.id,token:t}))
scene.id='test'
const combat={scene,id:'c',round:1,turn:1,started:true,combatant:turns[1],turns,combatants:turns}
game.combat=combat;game.combats=[combat];game.messages.contents=[]
globalThis.fromUuidSync=u=>scene.tokens.find(t=>t.uuid===u)
src.actor.getActiveTokens=()=>[src];src.actor.conditions={active:[]}
ok=true

const fixtures=JSON.parse(fs.readFileSync(new URL('./fixtures/timed-reactions.json', import.meta.url)))
const planOf=(t)=>compileAbility({type:'action',name:t.name,system:{slug:null,actionType:{value:'reaction'},actions:{value:null},traits:{value:t.traits},frequency:t.frequency,rules:[],description:{value:t.html}}},{actor:{name:t.actor,items:[]}})
let runs=0
async function run(t, mode, { per = null } = {}) {
 const p=planOf(t), name=t.name, f=t.frequency, seconds={PT1M:60,PT10M:600,PT1H:3600}[per??f.per]??60
 posted.length=0;game.messages.clear();src.actor.itemTypes.effect.length=0;combat.round=1;warned.length=0
 const freq={...f,value:1,per:per??f.per}
 const flags={}
 const item={actor:src.actor,name,uuid:'Actor.src.Item.'+p.builtin+mode+(++runs),system:{frequency:freq,actionType:{value:'reaction'}},flags:{[ID]:flags}}
 item.update=async(d,opts)=>{
  if(mode.startsWith('gmVeto')&&!('system.frequency.value' in d))return null
  if(mode!=='gmVetoNoPre'&&!opts?.['pf2e-automatic-ability-resolution-timedUse'])rx.onPreItemUpdate(item,d,opts)
  if('system.frequency.value' in d)freq.value=d['system.frequency.value']
  if('flags.'+ID+'.timedUse' in d)flags.timedUse=d['flags.'+ID+'.timedUse']
  if('flags.'+ID+'.-=timedUse' in d)delete flags.timedUse
  await rx.onItemUpdate(item,d,opts);return item}
 let removed=false,rerolled=0
 src.actor.itemTypes.action=[item]
 const cond={id:'cond',actor:src.actor,name:'Slowed',slug:'slowed',async delete(){src.actor.items.delete('cond')}}
 src.actor.items=new Map()
 const save={id:'save',flags:{}};game.messages.set('save',save)
 game.pf2e.Check={rerollFromMessage:async()=>{rerolled++}}
 const lookup=u=>u===item.uuid?(removed?null:item):scene.tokens.find(t=>t.uuid===u)??scene.tokens.map(t=>t.actor).find(a=>a.uuid===u)
 globalThis.fromUuidSync=lookup;globalThis.fromUuid=async u=>lookup(u)
 const out={}
 await rx.testing.withPlan(p,async api=>{
  async function trigger(time){
   game.time.worldTime=time;const n=posted.length
   if(p.builtin==='negate-condition'){src.actor.items.set('cond',cond);await api.onConditionGained(cond)}
   if(p.builtin==='save-reroll')await api.saveAnswers(save,{statistic:'reflex',outcome:'failure'},scene,combat,src)
   if(p.builtin==='crit-downgrade')await api.defend({},{outcome:'criticalSuccess',target:{token:src.uuid},type:'attack-roll',options:[]},scene,combat,ally)
   if(p.builtin==='withdraw'){
    const from={fromFar:far,fromSelf:src,fromHazard:far,fromNoActor:far}[mode]
    if(mode==='fromNoActor'){far.__actor??=far.actor;far.actor=null}else if(far.__actor){far.actor=far.__actor}
    if(far.actor)far.actor.isOfType=k=>mode==='fromHazard'?k==='hazard':k==='creature'
    game.messages.contents=from?[{id:'dmg'+(++runs),timestamp:Date.now(),speaker:{token:from.id},flags:{pf2e:{context:{type:'damage-roll',target:{token:src.uuid}}}},rolls:[{instances:[{type:'slashing',total:5}]}]}]:[]
    await api.onDamaged(src.actor,5)
   }
   const off=posted.slice(n).find(m=>m.flags?.[ID]?.reaction)
   if(off)off.update=async d=>{if(d['flags.'+ID+'.reaction'])off.flags[ID].reaction=d['flags.'+ID+'.reaction'];return off}
   return off
  }
  const off=await trigger(1000); if(!off){out.none=true;return}
  out.text=clean(off)
  if(mode==='missing')removed=true
  out.confirm=off.flags[ID].reaction.confirm??null
  ok=mode==='unsureNo'?false:mode==='unsureClose'?null:true; asked.length=0
  if(mode==='character'){item.actor={uuid:'Actor.pc',type:'character',name:'PC'}}
  if(mode==='stale')freq.value=0
  await api.press(off).catch(e=>{out.error=e.message})
  out.asked=asked.length; ok=true
  Object.assign(out,{status:off.flags[ID].reaction.status,count:freq.value,timer:flags.timedUse,marks:src.actor.itemTypes.effect.length,removed:!src.actor.items.has('cond'),rerolls:rerolled})
  if(!['base','gmVeto','gmVetoNoPre','cancelled','respend'].includes(mode))return
  if(mode==='cancelled'){
   // A GM edit whose preUpdate ran but which was then cancelled: the timer stands and refills at its time.
   rx.onPreItemUpdate(item,{'system.frequency.value':1},{})
  }
  if(mode==='respend'){
   // Restored by the GM and spent again by the module at the same world time: the new timer is its own.
   game.time.worldTime=1000;await item.update({'system.frequency.value':1})
   src.actor.itemTypes.effect.length=0;combat.round=5
   const again=await trigger(1000);if(again)await api.press(again)
   out.respent=freq.value===0&&!!flags.timedUse
  }
  if(mode.startsWith('gmVeto')){game.time.worldTime=1040;await item.update({'system.frequency.value':1});game.time.worldTime=1055;await item.update({'system.frequency.value':0})}
  src.actor.itemTypes.effect.length=0;combat.round=10;out.early=!!await trigger(1000+seconds-1);combat.round=11;out.due=!!await trigger(1000+seconds)
 })
 out.warned=[...warned]
 return out
}

for (const t of fixtures) test(`${t.actor}'s ${t.name} (${t.frequency.per}): spent once, back at its time; missing refused; GM's count stands`, async () => {
 const seconds={PT1M:60,PT1H:3600}[t.frequency.per]
 const base=await run(t,'base')
 assert.deepEqual([base.status,base.count,{...base.timer,id:typeof base.timer?.id},base.early,base.due],['used',0,{at:1000,value:0,id:'string'},false,true])
 const missing=await run(t,'missing')
 assert.deepEqual([missing.status,missing.marks,missing.count,missing.rerolls],['open',0,1,0])
 assert.match(missing.error,/isn't on Guardian any more/)
 if (t.name==='Dogged Persistence') assert.equal(missing.removed,false)
 const cancelled=await run(t,'cancelled')
 assert.deepEqual([cancelled.early,cancelled.due],[false,true],'a cancelled edit leaves the timer')
 const respend=await run(t,'respend')
 assert.deepEqual([respend.respent,respend.early,respend.due],[true,false,true],'two debits at one time are two timers')
 const character=await run(t,'character')
 assert.deepEqual([character.status,character.marks],['open',0])
 assert.match(character.error,/isn't on Guardian any more/)
 const stale=await run(t,'stale')
 assert.deepEqual([stale.status,stale.marks],['open',0])
 // The GM's own write clears the timer (preUpdateItem); where only the hook runs and its cleanup is refused, the exact timer is still void, one warning.
 const veto=await run(t,'gmVeto')
 assert.deepEqual([veto.early,veto.due,veto.warned.length],[false,false,0])
 const hookOnly=await run(t,'gmVetoNoPre')
 assert.deepEqual([hookOnly.early,hookOnly.due,hookOnly.warned.length],[false,false,1])
 const day=await run(t,'day',{per:'day'})
 if (['withdraw','crit-downgrade'].includes(planOf(t).builtin)) assert.equal(day.count,1,'a day use of these stays the GM\'s')
 assert.equal(day.timer,undefined)
 if (t.name==='Putrid Evanescence') {
  // (Recheck 98) Not known who dealt it: nobody named, the GM asked; a matched roll's source of any side named; its own damage, no offer.
  assert.doesNotMatch(base.text,/Ally/)
  assert.match(base.text,/Only if another creature dealt the damage/)
  const far=await run(t,'fromFar')
  assert.match(far.text,/Far damaged it \(5\)/)
  assert.doesNotMatch(far.text,/Only if another creature/)
  assert.equal((await run(t,'fromSelf')).none,true)
  // (Recheck 99) A hazard's matched damage: no offer. Not known: the GM's Yes spends once, No declines unspent, closing leaves it open unspent.
  assert.equal((await run(t,'fromHazard')).none,true)
  // (Recheck 100) A matched token whose actor can't be read: not named, the GM asked.
  const noActor=await run(t,'fromNoActor')
  assert.doesNotMatch(noActor.text,/Far/); assert.match(noActor.confirm,/Did another creature/); assert.equal(noActor.asked,1)
  const restored=await run(t,'fromFar'); assert.match(restored.text,/Far damaged it/)
  assert.match(base.confirm,/Did another creature deal this 5 damage to Guardian\?/)
  assert.deepEqual([base.asked,base.status,base.count],[1,'used',0])
  assert.equal(far.confirm,null)
  const no=await run(t,'unsureNo'); assert.deepEqual([no.status,no.count,no.marks],['declined',1,0])
  const close=await run(t,'unsureClose'); assert.deepEqual([close.status,close.count,close.marks],['open',1,0])
  assert.doesNotMatch(base.text,/Strike|beside another creature/)
  assert.match(base.text,new RegExp(`up to ${t.frequency.per==='PT1H'?30:100} feet to an unoccupied space it can see`))
  assert.match(base.text,/Invisible until the end of its next turn or until it uses a hostile action/)
 }
 void seconds
})
