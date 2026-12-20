// (2026-12-20, the 200-row follow-up audit, batch A part 1) Distraction at Apply: each creature's results by its trait — a humanoid stunned, an
// animal frightened and fleeing, any other living creature unaffected, one that's both the GM's.
import test from "node:test";
import assert from "node:assert/strict";

const ID = "pf2e-automatic-ability-resolution";
const posted = [];
const gm = { id: "gm", isGM: true, isSelf: true };
const users = Object.assign([gm], { activeGM: gm });
Object.assign(globalThis, {
    Hooks: { on() {}, callAll() {} },
    ui: { notifications: { error() {}, warn() {}, info() {} } },
    game: { user: gm, users, modules: { get: () => null }, messages: new Map(), time: { worldTime: 100 } },
    document: { getElementById: () => true, querySelectorAll: () => [] },
    ChatMessage: { getSpeaker: ({ actor }) => ({ alias: actor?.name }), getWhisperRecipients: () => [gm] },
    fromUuidSync: () => null
});
ChatMessage.create = async (data) => { const m = { id: `m${posted.length}`, ...data, getFlag(id, k) { return this.flags[id][k]; }, async update(d) { if (d[`flags.${ID}.card`]) this.flags[ID].card = d[`flags.${ID}.card`]; if (d.content) this.content = d.content; return this; } }; posted.push(m); game.messages.set(m.id, m); return m; };
globalThis.Roll = class { async evaluate() { return { total: 3 }; } };
globalThis.foundry = { utils: { deepClone: structuredClone } };
const live = await import("../scripts/live.js");
const { compileAbility } = await import("../src/compiler/index.js");
const { resolveSave } = await import("../../pf2e-resolution-core/src/families/save.js");
game.modules.get = () => ({ api: { registry: { resolve: resolveSave } } });
const scene = { uuid: "Scene.test", id: "test", grid: { size: 100, distance: 5 } };
function token(name, traits) {
    const written = [];
    const actor = { uuid: `Actor.${name}`, name, traits: new Set(traits), isOfType: () => true, getCondition: () => null, system: { attributes: { hp: { value: 20, max: 20 } }, traits: { value: traits } }, itemTypes: { condition: [], effect: [] }, statuses: new Set(), written,
        async increaseCondition(slug, options) { written.push([slug, options?.value ?? null]); }, async createEmbeddedDocuments() { return []; } };
    return { id: name, uuid: `Token.${name}`, name, parent: scene, x: 0, y: 0, width: 1, height: 1, elevation: 0, actor };
}
const swarm = token("Frogs", ["animal", "swarm"]);
const human = token("Human", ["humanoid", "human"]), wolf = token("Wolf", ["animal"]), drake = token("Drake", ["dragon"]), were = token("Were", ["humanoid", "animal"]);
scene.tokens = [swarm, human, wolf, drake, were];
globalThis.canvas = { scene };
globalThis.fromUuid = async (u) => [...scene.tokens, ...scene.tokens.map((t) => t.actor)].find((t) => t.uuid === u);
const html = "<p>Any living creature within the area of a frog swarm must attempt a @Check[will|dc:12] save. Humanoids that fail this save are @UUID[Compendium.pf2e.conditionitems.Item.dfCMdR4wnpbYNTix]{Stunned 1} (@UUID[Compendium.pf2e.conditionitems.Item.dfCMdR4wnpbYNTix]{Stunned 2} on a critical failure). Animals are @UUID[Compendium.pf2e.conditionitems.Item.TBSHQspnbcqxsmjL]{Frightened 1} on a successful save, @UUID[Compendium.pf2e.conditionitems.Item.TBSHQspnbcqxsmjL]{Frightened 2} and @UUID[Compendium.pf2e.conditionitems.Item.sDPxOjQ9kx2RZE8D]{Fleeing} on a failure, and @UUID[Compendium.pf2e.conditionitems.Item.TBSHQspnbcqxsmjL]{Frightened 3} and fleeing on a critical failure.</p>";
const item = { type: "action", name: "Distraction", actor: swarm.actor, uuid: null, system: { slug: null, actionType: { value: "action" }, actions: { value: 2 }, traits: { value: [] }, rules: [], description: { value: html } } };

test("Distraction: humanoid stunned, animal frightened and fleeing, a living dragon unaffected, a humanoid animal the GM's", async () => {
    await live.playAbility(item, compileAbility(item, { actor: swarm.actor }), swarm, [human, wolf, drake, were]);
    const card = posted.at(-1);
    const state = card.flags[ID].card;
    for (const target of state.targets) Object.assign(target, { degree: "failure", total: 5, natural: 5 });
    await live.asGM(card, "apply");
    assert.deepEqual([human, wolf, drake, were].map((t) => t.actor.written), [[["stunned", 1]], [["frightened", 2], ["fleeing", null]], [], []]);
    const results = card.flags[ID].card.results.join(" | ");
    assert.match(results, /Drake isn't an animal or a humanoid: unaffected\./);
    assert.match(results, /Were is animal and humanoid: its result is the GM's/);
});

test("Distraction: an animal's success still frightens it; a humanoid's success doesn't", async () => {
    for (const t of [human, wolf]) t.actor.written.length = 0;
    await live.playAbility(item, compileAbility(item, { actor: swarm.actor }), swarm, [human, wolf]);
    const card = posted.at(-1);
    for (const target of card.flags[ID].card.targets) Object.assign(target, { degree: "success", total: 15, natural: 10 });
    await live.asGM(card, "apply");
    assert.deepEqual([human.actor.written, wolf.actor.written], [[], [["frightened", 1]]]);
});

test("Distraction with a core that drops onlyTraits: refused, nothing written, the card open", async () => {
    for (const t of [human, wolf]) t.actor.written.length = 0;
    game.modules.get = () => ({ api: { registry: { resolve: async (plan, context, io) => { const result = await resolveSave(plan, context, io); return { ...result, changes: result.changes.map(({ onlyTraits, ...change }) => change) }; } } } });
    try {
        await live.playAbility(item, compileAbility(item, { actor: swarm.actor }), swarm, [human, wolf]);
        const card = posted.at(-1);
        for (const target of card.flags[ID].card.targets) Object.assign(target, { degree: "failure", total: 5, natural: 5 });
        await assert.rejects(live.asGM(card, "apply"), /newer PF2e Resolution Core/);
        assert.deepEqual([human.actor.written, wolf.actor.written, card.flags[ID].card.status], [[], [], "open"]);
    } finally { game.modules.get = () => ({ api: { registry: { resolve: resolveSave } } }); }
});

test("Distraction with nothing selected: the living creatures in its space — not a construct, nor one outside it", async () => {
    const far = token("Far", ["humanoid"]); far.x = 1200;
    const bot = token("Bot", ["construct"]); bot.actor.modeOfBeing = "construct";
    scene.tokens.push(far, bot);
    try {
        await live.playAbility(item, compileAbility(item, { actor: swarm.actor }), swarm, [far, bot]);
        assert.deepEqual(posted.at(-1).flags[ID].card.targets.map((t) => t.name), ["Human", "Wolf", "Drake", "Were"]);
    } finally { scene.tokens.splice(scene.tokens.indexOf(far), 2); }
});

test("Dirty Fighting: exactly one creature — none or two refused, one posted", async () => {
    const html = "<p>A mercenary throws dirt in an opponent's eyes or performs similar underhanded trick.</p>\n<hr />\n<p><strong>Effect</strong> The opponent must attempt a @Check[reflex|dc:17] save. On a failure, the PC gains the @UUID[Compendium.pf2e.conditionitems.Item.XgEqL1kFApUbl5Z2]{Blinded} condition for one round. On a critical failure, the duration increases to 2 rounds.</p>";
    const dirt = { ...item, name: "Dirty Fighting", system: { ...item.system, description: { value: html } } };
    const plan = compileAbility(dirt, { actor: swarm.actor });
    const count = posted.length;
    await live.playAbility(dirt, plan, swarm, []);
    await live.playAbility(dirt, plan, swarm, [human, wolf]);
    assert.equal(posted.length, count);
    await live.playAbility(dirt, plan, swarm, [human]);
    assert.deepEqual(posted.at(-1).flags[ID].card.targets.map((t) => t.name), ["Human"]);
});

test("Distraction with no token: refused, nothing posted; from its token with nothing selected: the occupants", async () => {
    const far = token("Far", ["humanoid"]); far.x = 1200;
    scene.tokens.push(far);
    try {
        const count = posted.length;
        await live.playAbility(item, compileAbility(item, { actor: swarm.actor }), null, [far, human]);
        await live.playAbility(item, compileAbility(item, { actor: swarm.actor }), { ...swarm, parent: null }, [far, human]);
        assert.equal(posted.length, count);
        await live.playAbility(item, compileAbility(item, { actor: swarm.actor }), swarm, []);
        assert.deepEqual(posted.at(-1).flags[ID].card.targets.map((t) => t.name), ["Human", "Wolf", "Drake", "Were"]);
    } finally { scene.tokens.splice(scene.tokens.indexOf(far), 1); }
});

test("Distraction: everyone leaves, Refresh area saves it empty — Apply writes nothing; back in, a fresh row with no old roll", async () => {
    for (const t of [human, wolf, drake, were]) t.actor.written.length = 0;
    const away = [wolf, drake, were];
    for (const t of away) t.x = 1200;
    try {
        await live.playAbility(item, compileAbility(item, { actor: swarm.actor }), swarm, []);
        const card = posted.at(-1);
        for (const target of card.flags[ID].card.targets) Object.assign(target, { degree: "failure", total: 5, natural: 5 });
        human.x = 1200;
        await live.asGM(card, "targets", null, {});
        assert.deepEqual(card.flags[ID].card.targets, []);
        human.x = 0;
        await live.asGM(card, "targets", null, {});
        assert.deepEqual(card.flags[ID].card.targets.map((t) => [t.name, t.degree ?? null]), [["Human", null]]);
        human.x = 1200;
        await live.asGM(card, "targets", null, {});
        await assert.rejects(live.asGM(card, "apply"), /nobody is in its area now; nothing was applied/);
        assert.deepEqual([human.actor.written, card.flags[ID].card.status], [[], "open"]);
    } finally { for (const t of [...away, human]) t.x = 0; }
});
