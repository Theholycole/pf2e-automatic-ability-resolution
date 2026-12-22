// Re-review 12-22 (Claude, from the reviewer's probe): a hidden creature's Shove card, rolled from the GM's client. HIDE=source|target.
const ID = "pf2e-automatic-ability-resolution";
const R = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const posted = [];
const users = [{ id: "gm", isGM: true, isSelf: true }, { id: "player", isGM: false }];
const rolls = [];
const lurkerActor = { uuid: "Actor.lurker", name: "Lurker", level: 3, getStatistic: (s) => ({ roll: async (args) => { rolls.push({ s, args }); return null; } }) };
const lurker = { uuid: "Token.lurker", name: "Lurker", hidden: process.env.HIDE !== "target", actor: lurkerActor };
const hero = { document: { uuid: "Token.hero" }, uuid: "Token.hero", name: "Hero", hidden: process.env.HIDE === "target", actor: { uuid: "Actor.hero", level: 3, getStatistic: () => ({ dc: { value: 20 } }), testUserPermission: (u) => u.id === "player" } };
const docs = { "Token.lurker": lurker, "Actor.lurker": lurkerActor, "Token.hero": hero, "Actor.hero": hero.actor };
Object.assign(globalThis, {
    Hooks: { on() {}, callAll() {} },
    ui: { notifications: { error() {}, warn() {}, info() {} } },
    game: { user: users[0], users: Object.assign(users, { activeGM: users[0], get: (id) => users.find(u => u.id === id) }), modules: { get: () => null }, messages: new Map(), pf2e: {} },
    document: { getElementById: () => true, querySelectorAll: () => [] },
    ChatMessage: { getSpeaker: () => ({ alias: "Lurker" }), create: async (data) => { const m = { id: `m${posted.length + 1}`, ...data, getFlag(id, k) { return this.flags?.[id]?.[k]; }, async update() {} }; posted.push(m); game.messages.set(m.id, m); return m; } },
    fromUuidSync: (u) => docs[u] ?? null,
    fromUuid: async (u) => docs[u] ?? null,
    foundry: { utils: { randomID: () => "r" + Math.random().toString(36).slice(2, 8) } }
});
const live = await import(R + "/scripts/live.js");
const none = { mode: "none", multiplier: 0, sourceComponentIds: [] };
const row = () => ({ damage: { ...none }, effects: [] });
const plan = { modelVersion: 13, source: { name: "Shove" }, rank: 1, traits: [], activation: { time: "1", traits: [] }, automation: { level: "automatic" }, targeting: { target: "1 creature" }, trigger: { event: "use" }, resolution: { kind: "check", check: { roll: "skill", statistic: "athletics", against: { dc: "target", statistic: "fortitude" } }, outcomes: { criticalSuccess: row(), success: row(), failure: row(), criticalFailure: row() } } };
const card = await live.postCard({ plan, item: { name: "Shove", uuid: null, level: 1 }, sourceActor: lurkerActor, sourceToken: lurker, tokens: [hero] });

const target = card.flags[ID].card.targets[0];
await live.asGM(card, "roll", target.id, {}).catch(e => console.log("err", e.message));

console.log(JSON.stringify(rolls.map(r => ({ messageMode: r.args.messageMode, rollMode: r.args.rollMode, dcLabel: r.args.dc?.label }))));
