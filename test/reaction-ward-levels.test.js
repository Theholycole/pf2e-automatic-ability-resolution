// (2026-12-20, Astra's batch-5 review, from its ward.mjs: Hammer Block for a ward on another level was offered.)
import test from "node:test";
import assert from "node:assert/strict";
const {setUpReactions}=await import('../scripts/reactions.js');
let posts=[],hooks={};
const scene={id:'scene',grid:{size:100,distance:5}},mon={id:'m',uuid:'Token.m',name:'Guard',x:0,y:0,level:'ground',parent:scene,disposition:-1,actor:{type:'npc',uuid:'Actor.m',name:'Guard',conditions:{active:[]},itemTypes:{effect:[],action:[{name:'Hammer Block',system:{actionType:{value:'reaction'}}}]},system:{actions:[{type:'strike',slug:'claw',label:'Claw'}]}}};
const hero={id:'h',uuid:'Token.h',name:'Archer',disposition:1,x:100,y:0,parent:scene,actor:{type:'character',isOfType:()=>true,itemTypes:{effect:[],action:[]}}};
const ward={...mon,id:'w',uuid:'Token.w',name:'Ward',x:0,y:100,actor:{...mon.actor,itemTypes:{action:[],effect:[]}}};scene.tokens=[mon,hero,ward];globalThis.fromUuid=async()=>ward;globalThis.fromUuidSync=()=>ward; hero.level='ground';
Object.assign(globalThis,{Hooks:{on:(k,f)=>hooks[k]=f},document:{querySelectorAll:()=>[]},game:{user:{isGM:true},users:{activeGM:{isSelf:true}},combats:[{scene,started:true,combatants:[{tokenId:'w'},{tokenId:'m'},{tokenId:'h'}]}],messages:{contents:[]}},ChatMessage:{getWhisperRecipients:()=>[],getSpeaker(){},create:async d=>posts.push(d)}});
setUpReactions({compileItem:()=>({builtin:'ally-ac-reaction',within:5,value:2})});
const counts={};
for(const level of ['ground','upper']){
posts=[];ward.level=level;
hooks.createChatMessage({id:'msg',rolls:[{total:21}],token:hero,flags:{pf2e:{context:{target:{token:'Token.w'},dc:{value:20},outcome:'success',type:'attack-roll',options:['item:ranged']}}}});
await new Promise(r=>setTimeout(r,20));
counts[level]=posts.length;
}

test('offered on the same level only', () => assert.deepEqual(counts, { ground: 1, upper: 0 }));
