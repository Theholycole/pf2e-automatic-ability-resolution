// (Follow-up audit C3-move-manual, 2026-12-20) Leaps, Steps and teleports placed by the GM: the squares shown, a pick checked again against
// the creatures and the token as they are now, the token moved (a teleport as a blink, a Step marked), each move once.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const ID = "pf2e-automatic-ability-resolution";
const { placementSquares, placementRefusal, moveFeet, moveChoices } = await import("../src/live/placement.js");

test("the landing squares: within the feet (5-10 diagonals), inside the scene, clear of other creatures", () => {
    assert.equal(moveFeet({ x: 0, y: 0 }, { x: 200, y: 200 }, 100), 15);
    const squares = placementSquares({ size: 100, mover: { x: 500, y: 500, w: 100, h: 100 }, feet: 10, others: [{ x: 600, y: 500, w: 100, h: 100 }], bounds: { x: 0, y: 0, width: 700, height: 700 } });
    const at = (x, y) => squares.some((square) => square.x === x && square.y === y);
    assert.equal(at(600, 500), false, "occupied");
    assert.equal(at(700, 500), false, "outside the scene");
    assert.equal(at(300, 500), true, "10 feet across");
    assert.equal(at(300, 300), false, "two diagonals are 15 feet");
    assert.equal(at(400, 300), true, "one diagonal and one across is 10 feet");
    assert.equal(squares[0].feet, 5);
    assert.equal(placementRefusal(squares, { x: 300, y: 300 }, 10), "That square isn't a clear space within 10 feet.");
    assert.equal(placementRefusal(squares, { x: 300, y: 500 }, 10), null);
    // (A Large creature: its whole space clear.)
    const large = placementSquares({ size: 100, mover: { x: 0, y: 0, w: 200, h: 200 }, feet: 5, others: [{ x: 200, y: 0, w: 100, h: 100 }] });
    assert.equal(large.some((square) => square.x === 100 && square.y === 0), false);
    assert.deepEqual(moveChoices({ basicLeap: true }, 30).map((choice) => [choice.feet, choice.rise ?? 0]), [[15, 0], [5, 3]]);
    assert.deepEqual(moveChoices({ basicLeap: true }, 20).map((choice) => [choice.feet, choice.rise ?? 0]), [[10, 0], [5, 3]]);
    assert.deepEqual(moveChoices({ basicLeap: true }, 10).map((choice) => [choice.feet, choice.rise ?? 0]), [[5, 3]]);
});

// --- The Foundry side, with doubles ---
const posted = [];
const warns = [];
const answers = { confirm: [], rise: 3 };
const scene = { id: "s", grid: { size: 100, distance: 5 }, dimensions: { sceneRect: { x: 0, y: 0, width: 2000, height: 2000 } }, tokens: [] };
const tokenOf = (name, x, y = 0) => {
    const token = { id: name, uuid: `Scene.s.Token.${name}`, name, x, y, width: 1, height: 1, elevation: 0, parent: scene, actor: { uuid: `Actor.${name}`, name, isDead: false, system: { movement: { speeds: { land: { value: 25 } } } } }, updates: [] };
    token.update = async (data, options) => { token.updates.push([data, options]); Object.assign(token, { x: data.x, y: data.y, ...(data.elevation !== undefined ? { elevation: data.elevation } : {}) }); return token; };
    return token;
};
const place = (...tokens) => { scene.tokens = Object.assign([...tokens], { get: (id) => tokens.find((token) => token.id === id) }); };
let onRise = null;
Object.assign(globalThis, {
    ui: { notifications: { warn: (text) => warns.push(text), info() {} } },
    game: { user: { isGM: true, id: "gm" }, messages: new Map() },
    canvas: { scene: { id: "s" } },
    ChatMessage: { getWhisperRecipients: () => [{ id: "gm" }], create: async (data) => { posted.push(data); return { id: `m${posted.length}`, ...data }; } },
    foundry: { applications: { api: { DialogV2: { prompt: async () => { await onRise?.(); return answers.rise; }, confirm: async () => answers.confirm.shift() ?? false, wait: async () => { const answer = answers.confirm.shift(); return answer === true ? "yes" : answer === false ? "no" : null; } } } } },
    fromUuid: async (uuid) => scene.tokens.find((token) => token.uuid === uuid) ?? null
});
const { placeToken, postMoves, pressMove, pressTeleport } = await import("../scripts/placement.js");
let vetoes = 0;
const messageOf = (data) => ({ id: `msg${Math.random()}`, ...data, flags: structuredClone(data.flags), async update(changes) { if (vetoes > 0) { vetoes--; return undefined; } this.flags[ID].card = structuredClone(changes[`flags.${ID}.card`]); this.content = changes.content; return this; } });

test("a pick checked again and the token moved: a refused square asks again, a teleport is a blink, a Step is marked", async () => {
    const mover = tokenOf("Mover", 500, 500);
    const other = tokenOf("Other", 600, 500);
    place(mover, other);
    const picks = [{ x: 600, y: 500 }, { x: 400, y: 500 }];
    warns.length = 0;
    assert.equal(await placeToken(mover, { label: "Teleport", feet: 10, action: "blink" }, { pick: async () => picks.shift() }), true);
    assert.deepEqual([mover.x, mover.y], [400, 500]);
    assert.match(warns[0], /isn't a clear space within 10 feet/);
    assert.deepEqual([mover.updates[0][0].action, mover.updates[0][1].animate], ["blink", false]);
    // (A Step: 5 feet, marked so it sets off no reaction; a token that moved meanwhile, nothing.)
    assert.equal(await placeToken(mover, { label: "Step", feet: 5, action: "walk", step: true }, { pick: async () => ({ x: 400, y: 400 }) }), true);
    assert.deepEqual(mover.updates[1][1][ID], { step: true });
    assert.equal(await placeToken(mover, { label: "Step", feet: 5, action: "walk" }, { pick: async () => { mover.x = 0; return { x: 100, y: 0 }; } }), null);
    assert.match(warns.at(-1), /moved meanwhile/);
    // (A Leap up: its rise asked, the elevation raised; straight up allowed, its own square with no height refused.)
    mover.x = 500; mover.y = 500;
    assert.equal(await placeToken(mover, { label: "Leap up", feet: 5, rise: 3, action: "jump" }, { pick: async () => ({ x: 500, y: 600 }) }), true);
    assert.deepEqual([mover.elevation, mover.updates.at(-1)[0].action], [3, "jump"]);
    assert.equal(await placeToken(mover, { label: "Leap up", feet: 5, rise: 3, action: "jump" }, { pick: async () => ({ x: 500, y: 600 }) }), true);
    assert.deepEqual([mover.x, mover.y, mover.elevation], [500, 600, 6]);
    answers.rise = 0;
    const tries = [{ x: 500, y: 600 }, null];
    assert.equal(await placeToken(mover, { label: "Leap up", feet: 5, rise: 3, action: "jump" }, { pick: async () => tries.shift() }), null);
    assert.ok(warns.some((text) => /where it stands/.test(text)));
    answers.rise = 3;
});

test("Astra's move review: a blocker during the prompt, another creature, another scene viewed — nothing moves", async () => {
    const mover = tokenOf("Mover", 500, 500);
    place(mover);
    warns.length = 0;
    // (A creature steps into the square while the height is asked.)
    onRise = async () => place(mover, tokenOf("Blocker", 500, 400));
    assert.equal(await placeToken(mover, { label: "Leap", feet: 10, rise: 3, action: "jump" }, { pick: async () => ({ x: 500, y: 400 }) }), null);
    assert.deepEqual([mover.x, mover.y, mover.updates.length], [500, 500, 0]);
    onRise = null;
    place(mover);
    // (Its token now another creature.)
    assert.equal(await placeToken(mover, { label: "Step", feet: 5, action: "walk" }, { actorUuid: "Actor.Someone", pick: async () => ({ x: 400, y: 500 }) }), null);
    assert.match(warns.at(-1), /another creature/);
    // (Another scene viewed.)
    canvas.scene = { id: "other" };
    assert.equal(await placeToken(mover, { label: "Step", feet: 5, action: "walk" }, { pick: async () => ({ x: 400, y: 500 }) }), null);
    assert.match(warns.at(-1), /View Mover's scene/);
    canvas.scene = { id: "s" };
    assert.equal(mover.updates.length, 0);
    // (Beside a creature: only the squares next to it, its height within 5 feet.)
    const victim = tokenOf("Victim", 800, 500);
    place(mover, victim);
    const shown = [];
    assert.equal(await placeToken(mover, { label: "Leap", feet: 15, rise: 10, action: "jump" }, { near: victim, pick: async (squares) => { shown.push(...squares); return null; } }), null);
    assert.ok(shown.length && shown.every((square) => square.x >= 700 && square.x <= 900 && square.y >= 400 && square.y <= 600));
    answers.rise = 10;
    const again = [{ x: 700, y: 500 }, null];
    assert.equal(await placeToken(mover, { label: "Leap", feet: 15, rise: 10, action: "jump" }, { near: victim, pick: async () => again.shift() }), null);
    assert.ok(warns.some((text) => /isn't beside Victim/.test(text)));
    answers.rise = 3;
});

test("the move card: bound to its Strike; reserved before moving, so a card that won't save moves nothing", async () => {
    const glaz = tokenOf("Glaz", 500, 500);
    place(glaz);
    posted.length = 0;
    const item = { uuid: "Item.k", name: "Knuckle Knock", actor: glaz.actor };
    await postMoves({ item, useId: "use-1", plan: { moves: [{ when: "before", choices: [{ basicLeap: true }, { label: "Stride or Climb instead (move its token)", manual: true }] }, { when: "after", needs: "hit", choices: [{ basicLeap: true }] }] }, sourceToken: glaz });
    const message = messageOf(posted[0]);
    const state = message.flags[ID].card;
    assert.deepEqual(state.moves.map((group) => group.choices.map((choice) => choice.label)), [["Leap: up to 10 feet across", "Leap up: 5 feet across, up to 3 feet up", "Stride or Climb instead (move its token)"], ["Leap: up to 10 feet across", "Leap up: 5 feet across, up to 3 feet up"]]);
    assert.match(message.content, /After its Strike hits: <button[^>]*data-group="1" data-choice="0"/);
    // (The card's save vetoed: nothing moves.)
    vetoes = 1;
    await assert.rejects(pressMove(message, state, { group: "0", choice: "0" }, { pick: async () => ({ x: 700, y: 500 }) }), /couldn't be saved/);
    assert.equal(glaz.x, 500);
    // (After its Strike: refused until a hit is seen, unless the GM says it hit.)
    let struck = null;
    const strikeFor = () => struck;
    struck = { outcome: "failure", target: null, from: glaz.uuid };
    assert.equal(await pressMove(message, state, { group: "1", choice: "0" }, { strikeFor, pick: async () => ({ x: 700, y: 500 }) }), null);
    assert.equal(glaz.x, 500);
    // (Before its Strike: refused once it's made.)
    await assert.rejects(pressMove(message, state, { group: "0", choice: "0" }, { strikeFor, pick: async () => ({ x: 700, y: 500 }) }), /already made/);
    struck = null;
    const next = await pressMove(message, state, { group: "0", choice: "0" }, { strikeFor, pick: async () => ({ x: 700, y: 500 }) });
    assert.deepEqual([next.moves[0].done, next.moves[1].done, glaz.x], [true, false, 700]);
    await assert.rejects(pressMove(message, state, { group: "0", choice: "1" }, { strikeFor }), /already made/);
    struck = { outcome: "success", target: null, from: glaz.uuid };
    assert.ok(await pressMove(message, message.flags[ID].card, { group: "1", choice: "0" }, { strikeFor, pick: async () => ({ x: 800, y: 500 }) }));
    assert.equal(glaz.x, 800);
    // (A pick given up frees the move again.)
    const other = messageOf(posted[0]);
    struck = null;
    assert.equal(await pressMove(other, other.flags[ID].card, { group: "0", choice: "0" }, { strikeFor, pick: async () => null }), null);
    assert.equal(other.flags[ID].card.moves[0].done, false);
});

test("Unified Timeline: itself always; the creature after a failure, or willing; its landing confirmed; each once; never a swapped creature", async () => {
    const ancient = tokenOf("Ancient", 1000, 1000);
    const hero = tokenOf("Hero", 1100, 1000);
    place(ancient, hero);
    const { createCard, cardHTML } = await import("../src/live/card.js");
    const timeline = { modelVersion: 13, targeting: { target: "the triggering creature", range: "10 feet", area: null }, trigger: { event: "use" }, teleportAfter: { feet: 10 }, resolution: { kind: "save", check: { roll: "save", statistic: "will", basic: false, against: { dc: "fixed", value: 42 } }, sharedDamage: null, outcomes: Object.fromEntries(["criticalSuccess", "success", "failure", "criticalFailure"].map((degree) => [degree, { damage: { mode: "none", multiplier: 0, sourceComponentIds: [] }, effects: [] }])) } };
    const made = createCard({ plan: timeline, ability: { name: "Unified Timeline", uuid: "Item.u" }, source: { tokenUuid: ancient.uuid, actorUuid: ancient.actor.uuid, name: "Ancient" }, targets: [{ id: "t0", name: "Hero", tokenUuid: hero.uuid, actorUuid: hero.actor.uuid }] });
    const card = { ...made, status: "applied", targets: made.targets.map((row) => ({ ...row, tokenUuid: hero.uuid, actorUuid: hero.actor.uuid, degree: "success" })) };
    const msg = messageOf({ flags: { [ID]: { card } } });
    assert.match(cardHTML(card), /Teleport Hero \(if willing\)/);
    answers.confirm = [false];
    await assert.rejects(pressTeleport(msg, card, { who: "target" }), /resisted/);
    const moved = await pressTeleport(msg, card, { who: "self" }, { pick: async () => ({ x: 900, y: 1000 }) });
    assert.deepEqual([moved.teleported, ancient.x, ancient.updates[0][0].action], [{ self: true }, 900, "blink"]);
    await assert.rejects(pressTeleport(msg, moved, { who: "self" }), /already made/);
    assert.doesNotMatch(cardHTML(moved), /data-who="self"/);
    // (Willing, its landing confirmed safe.)
    answers.confirm = [true, true];
    assert.ok(await pressTeleport(msg, moved, { who: "target" }, { pick: async () => ({ x: 1200, y: 1000 }) }));
    assert.equal(hero.x, 1200);
    // (A failure on a fresh card; the hero's token now another creature: refused, nothing moves.)
    const failed = { ...card, targets: [{ ...card.targets[0], degree: "failure" }] };
    const msg2 = messageOf({ flags: { [ID]: { card: failed } } });
    hero.actor = { ...hero.actor, uuid: "Actor.Swapped" };
    await assert.rejects(pressTeleport(msg2, failed, { who: "target" }, { pick: async () => ({ x: 1300, y: 1000 }) }), /another creature/);
    assert.equal(hero.x, 1200);
    hero.actor = { ...hero.actor, uuid: "Actor.Hero" };
    // (Its landing not confirmed safe: freed again.)
    answers.confirm = [false];
    assert.equal(await pressTeleport(msg2, failed, { who: "target" }, { pick: async () => ({ x: 1300, y: 1000 }) }), null);
    assert.deepEqual([hero.x, msg2.flags[ID].card.teleported.target], [1200, false]);
});

test("the readings carry their moves", async () => {
    const FIX = JSON.parse(fs.readFileSync(new URL("./fixtures/movement-c3.json", import.meta.url)));
    const { compileAbility } = await import("../src/compiler/index.js");
    const plan = (key) => {
        const fix = FIX[key];
        const actor = { name: fix.creature, items: [...fix.strikes.map((strike) => ({ type: "melee", name: strike.name, system: { traits: { value: strike.traits }, damageRolls: Object.fromEntries(strike.damage.map((roll, index) => [index, roll])) } })), ...fix.others.map((other) => ({ type: "action", name: other.name, system: { description: { value: other.description }, actionType: { value: "action" } } }))] };
        return compileAbility({ type: "action", name: key.split(" | ")[0], actor, system: { slug: null, actionType: { value: fix.actionType }, actions: { value: fix.actions }, traits: { value: fix.traits }, rules: fix.rules, description: { value: fix.description } } }, { actor, pack: fix.pack });
    };
    assert.deepEqual(plan("Powerful Leap | Akila Stormheel").moves[0].choices.map((choice) => [choice.feet, choice.rise]), [[50, 10], [10, 25]]);
    assert.deepEqual(plan("Knuckle Knock | Glaz Nixbrix").moves.map((group) => [group.when, group.needs ?? null, group.choices.some((choice) => choice.manual)]), [["before", null, true], ["after", "hit", true]]);
    assert.equal(plan("Powerful Leap | Akila Stormheel").moves[0].when, "during");
    const smash = plan(Object.keys(FIX).find((key) => key.startsWith("Gaseous Smash")));
    assert.deepEqual([smash.bindTarget, smash.moves[0].near], [true, "target"]);
    const impale = plan("Impaling Strike | Jackal Guard");
    assert.deepEqual([impale.strike, impale.strikeRanged, impale.onHit.damage, impale.moves[0].choices[0].step], ["spear", false, ["1d6[persistent,bleed]"], true]);
    assert.deepEqual(plan("Torch and Go | Burnbearer").moves, [{ when: "after", needs: "strike", choices: [{ label: "Step: 5 feet", feet: 5, action: "walk", step: true }] }]);
    assert.deepEqual(plan("Gaseous Smash | Amondi's Cruel Shiv" in FIX ? "Gaseous Smash | Amondi's Cruel Shiv" : Object.keys(FIX).find((key) => key.startsWith("Gaseous Smash"))).moves[0].choices[0].action, "jump");
});

test("Astra's move recheck: a reservation left behind is reconciled; only its own Strike counts; willing before any save; required moves", async () => {
    const glaz = tokenOf("Glaz2", 500, 500);
    place(glaz);
    posted.length = 0;
    const item = { uuid: "Item.k2", name: "Knuckle Knock", actor: glaz.actor };
    await postMoves({ item, useId: "use-2", plan: { strike: "buzz-saw knuckles", moves: [{ when: "before", required: true, choices: [{ label: "Step", feet: 5, action: "walk" }] }, { when: "after", needs: "hit", choices: [{ label: "Step", feet: 5, action: "walk" }] }] }, sourceToken: glaz });
    const message = messageOf(posted[0]);
    // (The final save refused: it moved, its reservation stays; 181 s later the press finds the token gone from where it was — no second move.)
    const real = message.update;
    let calls = 0;
    message.update = async function (changes) { calls++; if (calls === 2) return undefined; return real.call(this, changes); };
    const moved = await pressMove(message, message.flags[ID].card, { group: "0", choice: "0" }, { pick: async () => ({ x: 600, y: 500 }) });
    assert.equal(glaz.x, 600);
    assert.equal(moved.moves[0].done, true);
    message.flags[ID].card.moves[0].done.at -= 181000;
    message.update = real;
    // (Back where it started meanwhile: still the GM's to settle — a yes marks it done and nothing moves.)
    glaz.x = 500;
    answers.confirm = [true];
    assert.equal(await pressMove(message, message.flags[ID].card, { group: "0", choice: "0" }, { pick: async () => ({ x: 400, y: 500 }) }), null);
    assert.deepEqual([glaz.x, message.flags[ID].card.moves[0].done], [500, true]);
    glaz.x = 600;
    // (A token that hasn't arrived within the read-back: unsure — kept for the GM, never freed; a No then lets it be placed.)
    const slow = messageOf(posted[0]);
    const realUpdate = glaz.update;
    glaz.update = async (data, options) => { glaz.updates.push([data, options]); setTimeout(() => Object.assign(glaz, { x: data.x, y: data.y }), 4200); return glaz; };
    assert.equal(await pressMove(slow, slow.flags[ID].card, { group: "0", choice: "0" }, { pick: async () => ({ x: 700, y: 500 }) }), null);
    assert.equal(slow.flags[ID].card.moves[0].done.uncertain, true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    glaz.update = realUpdate;
    // (Its prompt closed: nothing settled, nothing moves.)
    answers.confirm = [null];
    await assert.rejects(pressMove(slow, slow.flags[ID].card, { group: "0", choice: "0" }, { pick: async () => ({ x: 800, y: 500 }) }), /still unsettled/);
    assert.equal(slow.flags[ID].card.moves[0].done.uncertain, true);
    answers.confirm = [false];
    assert.ok(await pressMove(slow, slow.flags[ID].card, { group: "0", choice: "0" }, { pick: async () => ({ x: 800, y: 500 }) }));
    assert.equal(glaz.x, 800);
    // (An update that throws after scheduling its move: unsure, not freed.)
    const thrown = messageOf(posted[0]);
    glaz.update = async (data) => { setTimeout(() => Object.assign(glaz, { x: data.x, y: data.y }), 4200); throw new Error("late"); };
    assert.equal(await pressMove(thrown, thrown.flags[ID].card, { group: "0", choice: "0" }, { pick: async () => ({ x: 900, y: 500 }) }), null);
    assert.equal(thrown.flags[ID].card.moves[0].done.uncertain, true);
    glaz.update = realUpdate;
    await new Promise((resolve) => setTimeout(resolve, 4300));
    glaz.x = 800;
    // (A hit with another weapon, or by another token, isn't its Strike: the GM asked, and a no moves nothing.)
    answers.confirm = [false, false];
    assert.equal(await pressMove(message, message.flags[ID].card, { group: "1", choice: "0" }, { strikeFor: () => ({ outcome: "success", weapon: "Dagger", from: glaz.uuid }), pick: async () => ({ x: 700, y: 500 }) }), null);
    assert.equal(await pressMove(message, message.flags[ID].card, { group: "1", choice: "0" }, { strikeFor: () => ({ outcome: "success", weapon: "Buzz-Saw Knuckles", from: "Scene.s.Token.Twin" }), pick: async () => ({ x: 700, y: 500 }) }), null);
    assert.ok(await pressMove(message, message.flags[ID].card, { group: "1", choice: "0" }, { strikeFor: () => ({ outcome: "success", weapon: "Buzz-Saw Knuckles", from: glaz.uuid }), pick: async () => ({ x: 700, y: 500 }) }));
    // (Required moves: read from the card in the chat.)
    const { requiredMovesMade } = await import("../scripts/placement.js");
    const fresh = messageOf(posted[0]);
    game.messages = new Map([[message.id, message], [fresh.id, fresh]]);
    assert.equal(requiredMovesMade(message.id), true);
    assert.equal(requiredMovesMade(fresh.id), false);
    assert.equal(requiredMovesMade(null), false);
    game.messages = new Map();
    // (No Strike recorded for this use: not a Strike — the GM asked.)
    answers.confirm = [false];
    assert.equal(await pressMove(fresh, fresh.flags[ID].card, { group: "1", choice: "0" }, { pick: async () => ({ x: 900, y: 500 }) }), null);
    // (Unified Timeline before any save: a willing creature's button, the GM asked.)
    const ancient = tokenOf("Ancient2", 1000, 1000);
    const hero = tokenOf("Hero2", 1100, 1000);
    place(ancient, hero);
    const { cardHTML } = await import("../src/live/card.js");
    const { createCard } = await import("../src/live/card.js");
    const timeline = { modelVersion: 13, targeting: { target: "the triggering creature", range: "10 feet", area: null }, trigger: { event: "use" }, teleportAfter: { feet: 10 }, resolution: { kind: "save", check: { roll: "save", statistic: "will", basic: false, against: { dc: "fixed", value: 42 } }, sharedDamage: null, outcomes: Object.fromEntries(["criticalSuccess", "success", "failure", "criticalFailure"].map((degree) => [degree, { damage: { mode: "none", multiplier: 0, sourceComponentIds: [] }, effects: [] }])) } };
    const made = createCard({ plan: timeline, ability: { name: "Unified Timeline", uuid: "Item.u" }, source: { tokenUuid: ancient.uuid, actorUuid: ancient.actor.uuid, name: "Ancient2" }, targets: [{ id: "t0", name: "Hero2", tokenUuid: hero.uuid, actorUuid: hero.actor.uuid }] });
    assert.notEqual(made.status, "applied");
    assert.match(cardHTML(made), /Teleport Hero2 \(if willing\)/);
    const msg = messageOf({ flags: { [ID]: { card: made } } });
    answers.confirm = [true, true];
    assert.ok(await pressTeleport(msg, made, { who: "target" }, { pick: async () => ({ x: 1200, y: 1000 }) }));
    assert.equal(hero.x, 1200);
});
