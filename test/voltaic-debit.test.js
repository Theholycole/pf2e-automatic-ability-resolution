// (Recheck 92, from Astra's edge.mjs) Voltaic Surge's use: a debit that throws, synchronously or on read-back, still settles the posted card once and
// blocks the ability; a fresh copy of the same item stays blocked; a swapped victim is refused.
import test from "node:test";
import assert from "node:assert/strict";
const warned = [];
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
globalThis.foundry={utils:{deepClone:structuredClone},applications:{api:{DialogV2:{confirm:async d=>{console.log(d.content);return ok}}}}}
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
const surge=(die,dc)=>`<p><strong>Trigger</strong> The technic zombie critically hits a creature with a fist Strike</p>\n<hr />\n<p><strong>Effect</strong> The Technic zombie releases a jolt of electricity through its fist, dealing @Damage[${die}[electricity]] damage to the target. Additionally, the target becomes @UUID[Compendium.pf2e.conditionitems.Item.i3OJZU2nk64Df3xm]{Clumsy 2} for 1 round (@Check[reflex|dc:${dc}|traits:damaging-effect] negates)</p>\n<p><strong>Frequency</strong> once per minute</p>`
const cases=[[362,'1d8',15],[367,'2d6',18]].map(([id,die,dc])=>{const html=surge(die,dc);return {id,name:'Voltaic Surge',html,p:compileAbility({type:'action',name:'Voltaic Surge',system:{slug:null,actionType:{value:'reaction'},actions:{value:null},traits:{value:['electricity']},rules:[],description:{value:html}}},{actor:{name:'Technic Zombie',items:[]}})}})
const itemFor=id=>{const {name,p,html}=cases.find(x=>x.id===id)
const item={name,actor:src.actor,uuid:'Item.'+id,system:{description:{value:html}}}
globalThis.fromUuid=async u=>u===item.uuid?item:orig(u)
return [item,p]}
async function post(id,list){
 posted.length=0;hits=[]
 await live.playAbility(...itemFor(id),src,list)
 return posted.find(m=>m.flags?.[ID]?.card)
}
const apply=async m=>{await live.asGM(m,'apply');console.log(clean(m).slice(-210))}
const { testing, onItemUpdate } = await import('../scripts/reactions.js')
globalThis.Roll=class{constructor(f){this.f=f}async evaluate(){return {total:this.f==="1d4"?4:Number.parseInt(this.f)||3}}}
const turns=scene.tokens.map(t=>({tokenId:t.id,token:t}))
scene.id='test'
const combat={scene,id:'c',round:1,turn:1,started:true,combatant:turns[1],turns,combatants:turns}
game.combat=combat;game.combats=[combat];game.messages.contents=[]
globalThis.fromUuidSync=u=>scene.tokens.find(t=>t.uuid===u)
src.actor.getActiveTokens=()=>[src];src.actor.conditions={active:[]}
ok=true
ChatMessage.getSpeaker=({actor,token})=>({alias:(actor??token).name})
const create=ChatMessage.create

let runs = 0
async function run(id, mode) {
 const [item,p]=itemFor(id)
 warned.length=0
 return testing.withPlan(p, (rx) => scenario(rx, id, mode, item, p))
}
async function scenario(rx, id, mode, item, p) {
 item.uuid+='.'+mode+'.'+(++runs); item.system.actionType={value:'reaction'}
 let current=item
 src.actor.itemTypes.action=[item]
 item.system.frequency={max:1,value:1,per:'PT1M'}
 let failRead=false
 item.update=d=>{if(mode==='sync')throw Error('synchronous debit');if(mode==='read')failRead=true;if(mode==='normal'){item.system.frequency.value=0;const t=Object.entries(d).find(([k])=>k.endsWith('.timedUse'));if(t)item.flags={[ID]:{timedUse:t[1]}}}return Promise.resolve(null)}
 posted.length=0;game.messages.clear();src.actor.itemTypes.effect.length=0;combat.round=1
 const savedActor=ally.actor
 globalThis.fromUuid=async u=>u==='Strike'?{name:'Fist'}:u===item.uuid?current:orig(u)
 globalThis.fromUuidSync=u=>{if(u===item.uuid&&failRead)throw Error('readback failed');if(u===item.uuid&&mode==='nullread')return {...current,system:{...current.system,frequency:{...current.system.frequency,value:null}}};return u===item.uuid?current:scene.tokens.find(t=>t.uuid===u)}
 async function trigger(){
  const n=posted.length
  await rx.ownStrike({outcome:'criticalSuccess',target:{token:ally.uuid},options:[]},scene,combat,src)
  const off=posted.slice(n).find(m=>m.flags?.[ID]?.reaction)
  if(off) off.update=async d=>{if(d['flags.'+ID+'.reaction'])off.flags[ID].reaction=d['flags.'+ID+'.reaction'];if(d.content)off.content=d.content;return off}
  return off
 }
 const off=await trigger()
 if(mode==='victim')ally.actor=far.actor
 const press=async o=>rx.press(o).catch(()=>null)
 await press(off)
 if(['sync','read'].includes(mode))await press(off)
 ally.actor=savedActor
 const stat=()=>[off.flags[ID].reaction.status,posted.filter(m=>m.flags?.[ID]?.card).length,src.actor.itemTypes.effect.length]
 const first=stat()
 let again=null
 if(['same','replace','normal','nullread'].includes(mode)){
  combat.round++;src.actor.itemTypes.effect.length=0
  if(mode==='replace'){current={...item,system:structuredClone(item.system)};src.actor.itemTypes.action=[current]}
  const next=await trigger()
  if(next)await press(next)
  again=[!!next,stat()[1]]
 }
 return {first,again}
}

for (const id of [362, 367]) {
 test(`Voltaic Surge ${id}: a swapped victim refused; a failed debit (vetoed, thrown, unreadable) settles one card and blocks reuse, a fresh copy too`, async () => {
  assert.deepEqual((await run(id,'victim')).first, ['open',0,0])
  assert.deepEqual(await run(id,'same'), {first:['used',1,1],again:[false,1]})
  assert.deepEqual(await run(id,'replace'), {first:['used',1,1],again:[false,1]})
  for (const mode of ['same','replace']) { await run(id,mode); assert.ok(warned.some((text)=>/couldn't be recorded/.test(text)), mode) }
  await run(id,'normal'); assert.deepEqual(warned, [], 'a recorded use warns nobody')
  await run(id,'sync'); assert.ok(warned.some((text)=>/couldn't be recorded/.test(text)), 'sync')
  assert.deepEqual((await run(id,'sync')).first, ['used',1,1])
  assert.deepEqual((await run(id,'read')).first, ['used',1,1])
  assert.ok(warned.some((text)=>/couldn't be recorded on the sheet/.test(text)))
  assert.deepEqual(await run(id,'normal'), {first:['used',1,1],again:[false,1]})
  const read=await run(id,'nullread')
  assert.deepEqual(read, {first:['used',1,1],again:[false,1]})
  assert.ok(warned.some((text)=>/couldn't be recorded on the sheet/.test(text)))
 })
}

test("withPlan restores the compiler after its scenario", async () => {
 const before = await testing.withPlan({ marker: 1 }, async () => "ran");
 assert.equal(before, "ran");
 await assert.rejects(testing.withPlan({ marker: 2 }, async () => { throw new Error("inside"); }), /inside/);
});

// (Recheck 94) Nested: an inner scenario's plan is dropped on return and on throw — a later Strike in the outer scenario uses the outer plan.
test("a nested withPlan restores the outer plan for the next Strike", async () => {
 const [item, p] = itemFor(362)
 item.uuid += '.nested'; item.system.actionType = { value: 'reaction' }; item.system.frequency = { max: 1, value: 1, per: 'PT1M' }
 item.update = async () => { item.system.frequency.value = 0; return item }
 src.actor.itemTypes.action = [item]
 globalThis.fromUuid = async (u) => u === 'Strike' ? { name: 'Fist' } : u === item.uuid ? item : orig(u)
 globalThis.fromUuidSync = (u) => u === item.uuid ? item : scene.tokens.find((t) => t.uuid === u)
 const offers = async (api) => { const n = posted.length; await api.ownStrike({ outcome: 'criticalSuccess', target: { token: ally.uuid }, options: [] }, scene, combat, src); return posted.slice(n).filter((m) => m.flags?.[ID]?.reaction).length }
 await testing.withPlan(p, async (outer) => {
  await testing.withPlan(null, async (inner) => assert.equal(await offers(inner), 0))
  assert.equal(await offers(outer), 1, 'after return')
  await assert.rejects(testing.withPlan(null, async () => { throw new Error('inner') }), /inner/)
  assert.equal(await offers(outer), 1, 'after throw')
 })
})

// (Live check 12-20) PF2e never refills a PT1M use for an NPC in play: one this module spent comes back after 60 s of world time, not before.
test("a spent once-per-minute use returns after a minute of world time", async () => {
 const [item, p] = itemFor(362)
 item.uuid += '.minute'; item.system.actionType = { value: 'reaction' }; item.system.frequency = { max: 1, value: 1, per: 'PT1M' }; item.flags = {}
 item.update = async (d) => { for (const [k, v] of Object.entries(d)) { if (k === 'system.frequency.value') item.system.frequency.value = v; else if (k.endsWith('-=timedUse')) delete item.flags[ID]?.timedUse; else if (k.endsWith('.timedUse')) (item.flags[ID] ??= {}).timedUse = v } return item }
 src.actor.itemTypes.action = [item]
 globalThis.fromUuid = async (u) => u === 'Strike' ? { name: 'Fist' } : u === item.uuid ? item : orig(u)
 globalThis.fromUuidSync = (u) => u === item.uuid ? item : scene.tokens.find((t) => t.uuid === u)
 game.time = { worldTime: 1000 }; combat.round = 1
 await testing.withPlan(p, async (api) => {
  const strike = async () => { const n = posted.length; await api.ownStrike({ outcome: 'criticalSuccess', target: { token: ally.uuid }, options: [] }, scene, combat, src); const off = posted.slice(n).find((m) => m.flags?.[ID]?.reaction); if (off) off.update = async (d) => { if (d['flags.' + ID + '.reaction']) off.flags[ID].reaction = d['flags.' + ID + '.reaction']; return off }; return off }
  const first = await strike(); await api.press(first)
  assert.deepEqual([item.system.frequency.value, item.flags[ID].timedUse.at, item.flags[ID].timedUse.value], [0, 1000, 0])
  game.time.worldTime = 1054; combat.round = 10; src.actor.itemTypes.effect.length = 0
  assert.equal(await strike(), undefined, '54 s later: none')
  game.time.worldTime = 1060; combat.round = 11
  assert.ok(await strike(), '60 s later: offered')
  assert.equal(item.system.frequency.value, 1)
 })
})

// (Recheck 96) The timer: void on a GM's count change (no Strike between), verified on the debit, its refill caught and checked; PT10M at 600 s;
// a day's use never timed.
async function timedCase(label, { per = 'PT1M', update = null } = {}) {
 const [item, p] = itemFor(362)
 item.uuid += '.' + label + '.' + (++runs); item.system.actionType = { value: 'reaction' }; item.system.frequency = { max: 1, value: 1, per }; item.flags = {}
 const store = (d) => { for (const [k, v] of Object.entries(d)) { if (k === 'system.frequency.value') item.system.frequency.value = v; else if (k.endsWith('-=timedUse')) delete item.flags[ID]?.timedUse; else if (k.endsWith('.timedUse')) (item.flags[ID] ??= {}).timedUse = v } return item }
 item.update = (d, o) => update ? update(d, o, store) : Promise.resolve(store(d))
 src.actor.itemTypes.action = [item]
 globalThis.fromUuid = async (u) => u === 'Strike' ? { name: 'Fist' } : u === item.uuid ? item : orig(u)
 globalThis.fromUuidSync = (u) => u === item.uuid ? item : scene.tokens.find((t) => t.uuid === u)
 game.time = { worldTime: 1000 }; combat.round = 1; warned.length = 0
 return { item, p }
}
const strikeWith = async (api) => { src.actor.itemTypes.effect.length = 0; combat.round++; const n = posted.length; await api.ownStrike({ outcome: 'criticalSuccess', target: { token: ally.uuid }, options: [] }, scene, combat, src); const off = posted.slice(n).find((m) => m.flags?.[ID]?.reaction); if (off) { off.update = async (d) => { if (d['flags.' + ID + '.reaction']) off.flags[ID].reaction = d['flags.' + ID + '.reaction']; return off }; await api.press(off) } return off }
const timerWarn = () => warned.some((text) => /timer couldn't be saved/.test(text))

test("a GM's restore and spend void the module's timer, with no Strike between", async () => {
 const { item, p } = await timedCase('override')
 await testing.withPlan(p, async (api) => {
  assert.ok(await strikeWith(api))
  game.time.worldTime = 1040; item.system.frequency.value = 1; await onItemUpdate(item, { system: { frequency: { value: 1 } } }, {})
  game.time.worldTime = 1055; item.system.frequency.value = 0; await onItemUpdate(item, { 'system.frequency.value': 0 }, {})
  game.time.worldTime = 1060
  assert.equal(await strikeWith(api), undefined, "the GM's spend stands")
  assert.equal(item.system.frequency.value, 0)
  assert.equal(item.flags[ID]?.timedUse, undefined)
 })
})

test("a debit whose timer is lost: the card settled, the GM told to reset by hand, no refill", async () => {
 const { item, p } = await timedCase('loststamp', { update: (d, o, store) => { delete d[Object.keys(d).find((k) => k.endsWith('.timedUse'))]; return Promise.resolve(store(d)) } })
 await testing.withPlan(p, async (api) => {
  const off = await strikeWith(api)
  assert.equal(off.flags[ID].reaction.status, 'used')
  assert.ok(timerWarn())
  game.time.worldTime = 1060
  assert.equal(await strikeWith(api), undefined)
 })
})

for (const mode of ['throw', 'veto', 'lostclear']) test(`a refill that ${mode === 'throw' ? 'throws' : mode === 'veto' ? 'is vetoed' : "doesn't clear its timer"}: caught, the GM told, never refilled twice`, async () => {
 let refilling = false
 const { item, p } = await timedCase('refill-' + mode, { update: (d, o, store) => {
  if (!refilling || !('system.frequency.value' in d) || d['system.frequency.value'] !== 1) return Promise.resolve(store(d))
  if (mode === 'throw') throw new Error('sync refill')
  if (mode === 'veto') return Promise.resolve(null)
  item.system.frequency.value = 1; return Promise.resolve(item)
 } })
 await testing.withPlan(p, async (api) => {
  assert.ok(await strikeWith(api))
  refilling = true; game.time.worldTime = 1060
  const again = await strikeWith(api)
  assert.ok(warned.some((text) => /couldn't be restored|couldn't be cleared/.test(text)), 'warned')
  if (mode === 'lostclear') {
   assert.ok(again, 'the count did return')
   item.system.frequency.value = 0; delete item.flags[ID].timedUse
   game.time.worldTime = 1065
   assert.equal(await strikeWith(api), undefined, 'no second refill from the old mark')
  } else {
   assert.equal(again, undefined)
   assert.equal(item.system.frequency.value, 0)
  }
 })
})

test("PT10M: 599 s none, 600 s back; a day's use gets no timer", async () => {
 const { item, p } = await timedCase('ten', { per: 'PT10M' })
 await testing.withPlan(p, async (api) => {
  assert.ok(await strikeWith(api))
  game.time.worldTime = 1599; assert.equal(await strikeWith(api), undefined)
  game.time.worldTime = 1600; assert.ok(await strikeWith(api))
 })
 const day = await timedCase('day', { per: 'day' })
 await testing.withPlan(day.p, async (api) => {
  assert.ok(await strikeWith(api))
  assert.equal(day.item.flags[ID]?.timedUse, undefined)
  game.time.worldTime = 100000; assert.equal(await strikeWith(api), undefined)
 })
})
