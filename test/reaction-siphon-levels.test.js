// (2026-12-20, Astra's batch-5 review, from its siphon.mjs: Siphon Life from a healing caster on another level was offered.)
import test from "node:test";
import assert from "node:assert/strict";
const {setUpReactions}=await import('../scripts/reactions.js');
let posts=[],hooks={};
const scene={id:'scene',grid:{size:100,distance:5}},mon={id:'m',uuid:'Token.m',name:'Guard',x:0,y:0,level:'ground',parent:scene,disposition:-1,actor:{type:'npc',uuid:'Actor.m',name:'Guard',conditions:{active:[]},itemTypes:{effect:[],action:[{name:'Siphon Life',system:{actionType:{value:'reaction'}}}]},system:{actions:[{type:'strike',slug:'claw',label:'Claw'}]}}};
const hero={id:'h',uuid:'Token.h',name:'Archer',disposition:1,x:100,y:0,parent:scene,actor:{type:'character',isOfType:()=>true,itemTypes:{effect:[],action:[]}}};
scene.tokens=[mon,hero];
Object.assign(globalThis,{Hooks:{on:(k,f)=>hooks[k]=f},document:{querySelectorAll:()=>[]},game:{user:{isGM:true},users:{activeGM:{isSelf:true}},combats:[{scene,started:true,combatants:[{tokenId:'m'},{tokenId:'h'}]}],messages:{contents:[]}},ChatMessage:{getWhisperRecipients:()=>[],getSpeaker(){},create:async d=>posts.push(d)}});
setUpReactions({compileItem:()=>({builtin:'heal-siphon'})});
const counts={};
for(const level of ['ground','upper']){
posts=[];hero.level=level;
hooks.createChatMessage({token:hero,item:{system:{traits:{value:['healing']}}},flags:{pf2e:{origin:{type:'spell'},context:{type:'spell-cast'}}}});
await new Promise(r=>setTimeout(r,20));
counts[level]=posts.length;
}

test('offered on the same level only', () => assert.deepEqual(counts, { ground: 1, upper: 0 }));
