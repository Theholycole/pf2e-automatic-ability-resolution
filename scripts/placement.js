// (Follow-up audit C3-move-manual, 2026-12-20) The moves an ability prints, placed by the GM on the canvas: Unified Timeline's teleports,
// a Leap's landing (Powerful Leap, Knuckle Knock, Gaseous Smash), Torch and Go's Step. The squares it may land in are shown; the GM clicks
// one (right-click or Escape gives up); the square is checked again against the creatures and the token as they are now, then the token
// moves — a teleport as Foundry's blink, a Step marked so it sets off no reaction, a Leap as a jump.
import { placementSquares, placementRefusal, moveChoices } from "../src/live/placement.js";
import { cardHTML } from "../src/live/card.js";

const ID = "pf2e-automatic-ability-resolution";
const LAYER = "aar-placement";
const warn = (text) => { ui.notifications?.warn?.(text); return null; };
const docOf = (token) => token?.document ?? token;
const levelOf = (token) => token?.level?.id ?? token?.level ?? token?._source?.level ?? null;
const sameLevel = (a, b) => !levelOf(a) || !levelOf(b) || levelOf(a) === levelOf(b);
let picking = false;

// The other creatures' spaces on its scene and Level, as they stand now.
function othersOf(token) {
    const scene = token.parent;
    const size = scene?.grid?.size ?? 100;
    return [...(scene?.tokens ?? [])].filter((other) => other.id !== token.id && sameLevel(token, other) && other.actor && !(other.actor.isDead ?? false))
        .map((other) => ({ x: other.x, y: other.y, w: Number(other.width ?? 1) * size, h: Number(other.height ?? 1) * size }));
}

function squaresFor(token, move, near = null) {
    const scene = token.parent;
    const size = scene?.grid?.size ?? 100;
    const rect = scene?.dimensions?.sceneRect ?? null;
    const squares = placementSquares({ size, gridFeet: Number(scene?.grid?.distance) || 5, mover: { x: token.x, y: token.y, w: Number(token.width ?? 1) * size, h: Number(token.height ?? 1) * size }, feet: move.feet, others: othersOf(token), bounds: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null, includeOrigin: Number(move.rise) > 0 });
    // (Astra's move review, Gaseous Smash: "land in a square adjacent to a target creature" — only squares beside it.)
    if (!near) return squares;
    const w = Number(token.width ?? 1) * size, h = Number(token.height ?? 1) * size;
    const nw = Number(near.width ?? 1) * size, nh = Number(near.height ?? 1) * size;
    return squares.filter((square) => square.x <= near.x + nw && near.x <= square.x + w && square.y <= near.y + nh && near.y <= square.y + h);
}

// The token as it is now, against where it stood: the same creature, still on its scene, where it was, on its Level, its scene the one viewed.
function unchanged(token, start, actorUuid) {
    if (!token.parent?.tokens?.get?.(token.id) && token.parent?.tokens?.get) return `${token.name} isn't on its scene any more.`;
    if (token.actor?.uuid !== actorUuid) return `${token.name}'s token is now another creature. Nothing was moved.`;
    if (globalThis.canvas && canvas.scene?.id !== token.parent?.id) return `View ${token.name}'s scene to place it.`;
    if (token.x !== start.x || token.y !== start.y || Number(token.elevation ?? 0) !== start.elevation || levelOf(token) !== start.level) return `${token.name} moved meanwhile — use the button again.`;
    return null;
}

// The GM's click on the canvas, as a square's top-left point; null for a right-click, Escape, two minutes without one, or another scene viewed.
function clickedSquare(squares, token) {
    return new Promise((resolve) => {
        const stage = globalThis.canvas?.stage;
        if (!stage?.on) return resolve(null);
        let done = false;
        const finish = (value) => {
            if (done) return;
            done = true;
            stage.off?.("pointerdown", down);
            document.removeEventListener?.("keydown", key);
            Hooks.off?.("canvasTearDown", away);
            clearTimeout(timer);
            resolve(value);
        };
        const down = (event) => {
            if (event?.button === 2) return finish(null);
            if (canvas.scene?.id !== token?.parent?.id) return finish(null);
            const point = event?.getLocalPosition ? event.getLocalPosition(stage) : event?.data?.getLocalPosition?.(stage);
            finish(point ? canvas.grid.getTopLeftPoint(point) : null);
        };
        const key = (event) => { if (event.key === "Escape") finish(null); };
        const away = () => finish(null);
        const timer = setTimeout(() => finish(null), 120000);
        stage.on("pointerdown", down);
        document.addEventListener?.("keydown", key);
        Hooks.once?.("canvasTearDown", away);
    });
}

function show(squares) {
    const grid = globalThis.canvas?.interface?.grid;
    if (!grid?.addHighlightLayer) return;
    grid.addHighlightLayer(LAYER);
    grid.clearHighlightLayer?.(LAYER);
    for (const square of squares) grid.highlightPosition(LAYER, { x: square.x, y: square.y, color: 0x33bbff, border: 0x0066aa });
}
const hide = () => globalThis.canvas?.interface?.grid?.destroyHighlightLayer?.(LAYER);

// How far up it goes (0 to the most its Leap allows), asked after its square.
async function riseOf(max) {
    if (!max) return 0;
    const value = await foundry.applications.api.DialogV2.prompt({
        window: { title: "Leap" }, rejectClose: false,
        content: `<label>Feet up (0 to ${max})<input type="number" name="rise" min="0" max="${max}" step="1" value="0" required></label>`,
        ok: { label: "Land", callback: (_, button) => button.form.elements.rise.valueAsNumber }
    });
    return Number.isInteger(value) && value >= 0 && value <= max ? value : null;
}

export async function confirms(title, question) {
    const Dialog = globalThis.foundry?.applications?.api?.DialogV2;
    if (typeof Dialog?.confirm !== "function") return false;
    return Boolean(await Promise.resolve(Dialog.confirm({ window: { title }, content: `<p>${question}</p>`, rejectClose: false })).catch(() => false));
}

// One move for one token: { label, feet, action ("blink", "jump", "walk"), rise?, step? } → true when it landed where the GM picked.
// pick: the square chooser (the canvas click; a test's own). actorUuid: the creature it must still be. near: a token to land beside (its
// height within 5 feet too). safe: a question the GM answers before it moves (a teleport's landing it can't read).
export async function placeToken(placed, move, { pick = clickedSquare, actorUuid = null, near = null, safe = null } = {}) {
    const token = docOf(placed);
    if (!token?.parent) return warn("Its token isn't on a scene.");
    if (picking) return warn("Finish the move being placed first.");
    picking = true;
    try {
        const start = { x: token.x, y: token.y, elevation: Number(token.elevation ?? 0), level: levelOf(token) };
        const who = actorUuid ?? token.actor?.uuid;
        const nearStart = near ? { x: near.x, y: near.y, elevation: Number(near.elevation ?? 0), level: levelOf(near) } : null;
        const nearMoved = () => near && (near.x !== nearStart.x || near.y !== nearStart.y || Number(near.elevation ?? 0) !== nearStart.elevation || levelOf(near) !== nearStart.level || !sameLevel(token, near) || near.parent?.id !== token.parent?.id);
        const problem = () => unchanged(token, start, who) ?? (nearMoved() ? `${near.name} moved meanwhile — use the button again.` : null);
        let refused = problem();
        if (refused) return warn(refused);
        let squares = squaresFor(token, move, near);
        if (!squares.length) return warn(`${token.name}: no clear square within ${move.feet} feet${near ? ` beside ${near.name}` : ""}. Move it by hand, or not at all.`);
        show(squares);
        ui.notifications?.info?.(`${move.label} — ${token.name}: click a highlighted square (right-click or Escape to stop).`);
        for (;;) {
            const point = await pick(squares, token);
            if (!point) return warn(`${token.name} wasn't moved.`);
            if ((refused = problem())) return warn(refused);
            squares = squaresFor(token, move, near);
            show(squares);
            if ((refused = placementRefusal(squares, point, move.feet))) { warn(refused); continue; }
            const rise = await riseOf(move.rise ?? 0);
            if (rise === null) return warn(`${token.name} wasn't moved.`);
            const elevation = start.elevation + rise;
            if (point.x === start.x && point.y === start.y && !rise) { warn("That's where it stands: pick another square, or a height."); continue; }
            if (near && Math.abs(elevation - Number(near.elevation ?? 0)) > 5) { warn(`That height isn't beside ${near.name}: within 5 feet of its ${Number(near.elevation ?? 0)}.`); continue; }
            if (safe && !await confirms(move.label, safe)) return warn(`${token.name} wasn't moved.`);
            // (Astra's move review: everything checked again after the prompts — the creature, its place, its Level, the square still clear.)
            if ((refused = problem())) return warn(refused);
            if ((refused = placementRefusal(squaresFor(token, move, near), point, move.feet))) return warn(`${refused} Use the button again.`);
            const to = { x: point.x, y: point.y, ...(rise ? { elevation } : {}) };
            let refusedOutright = false;
            try {
                const result = await token.update({ ...to, action: move.action ?? "walk" }, { animate: move.action !== "blink", [ID]: move.step ? { step: true } : {} });
                refusedOutright = result === undefined && token.x === start.x && token.y === start.y;
            } catch { /* (Astra's move recheck: a throw may come after the move was scheduled — unsure, never a refusal.) */ }
            // (Live e7, 12-20: Foundry v14 records a token's movement after the update resolves — its place read back over a few seconds.)
            const there = () => token.x === to.x && token.y === to.y && Number(token.elevation ?? 0) === elevation;
            for (let tries = 0; tries < 40 && !there(); tries++) await new Promise((resolve) => setTimeout(resolve, 100));
            if (there()) return true;
            // (Astra's move recheck: a move that may still land isn't a failure — "unsure", for the GM to settle; only a refused update is.)
            if (refusedOutright) return warn(`${token.name} couldn't be moved there. Move it by hand if it should.`);
            warn(`${token.name} hasn't arrived yet — check where it is before pressing again.`);
            return "unsure";
        }
    } finally {
        hide();
        picking = false;
    }
}

// --- The move card: a strike-activity's Leap or Step, the GM's to place ---------------------------------------------------------------

// plan.moves: [{ when: "before" | "after" | "during", needs?: "hit" | "strike", near?: "target", choices: [{ label, feet, action, rise?,
// step?, basicLeap?, manual? }] }] → its card, GM-only, bound to this use (when, and the creature it's aimed at).
export async function postMoves({ item, plan, sourceToken, target = null, useId = null }) {
    const token = docOf(sourceToken);
    if (!token?.uuid || !plan?.moves?.length) return null;
    const speed = Number(item.actor?.system?.movement?.speeds?.land?.value ?? item.actor?.system?.attributes?.speed?.value ?? item.actor?.attributes?.speed?.value) || 0;
    const moves = plan.moves.map((group) => ({ when: group.when, needs: group.needs ?? null, near: group.near ?? null, required: Boolean(group.required), done: false, choices: group.choices.flatMap((choice) => moveChoices(choice, speed)) }));
    const aimed = docOf(target);
    const state = { kind: "move", status: "applied", gmOnly: true, at: Date.now(), useId, strike: plan.strike ?? null, source: { tokenUuid: token.uuid, actorUuid: item.actor.uuid, name: token.name }, ability: { uuid: item.uuid, name: item.name }, targets: aimed?.uuid ? [{ name: aimed.name, tokenUuid: aimed.uuid, actorUuid: aimed.actor?.uuid ?? null }] : [], moves, plan: { moveCard: true }, results: [] };
    return ChatMessage.create({ speaker: { alias: "GM" }, whisper: ChatMessage.getWhisperRecipients("GM").map((user) => user.id), content: cardHTML(state), flags: { [ID]: { card: state } } });
}

const RESERVE = 3 * 60 * 1000;
const busy = new Set();
const savedCard = (message) => (globalThis.game?.messages?.get?.(message.id) ?? message)?.flags?.[ID]?.card ?? null;
// The card written, then read back; null when it wasn't saved.
async function save(message, next, check) {
    try { await message.update({ content: cardHTML(next), [`flags.${ID}.card`]: next }); } catch { return null; }
    return check(savedCard(message)) ? next : null;
}
const held = (mark) => mark && mark !== true && Date.now() - Number(mark.at ?? 0) < RESERVE;
const spot = (token) => ({ x: token.x, y: token.y, elevation: Number(token.elevation ?? 0) });
// (Astra's move rechecks: a move attempted but never confirmed — the card's last save refused, a client gone, a token not yet arrived — is the
// GM's to settle; neither the clock nor where the token stands now proves it didn't happen.)
const unsettled = (mark) => mark && mark !== true && (mark.uncertain || !held(mark));
// "yes", "no", or null when the dialog is closed or fails — then the reservation stays as it is.
async function settle(name, label) {
    const Dialog = globalThis.foundry?.applications?.api?.DialogV2;
    if (typeof Dialog?.wait !== "function") return null;
    const answer = await Promise.resolve(Dialog.wait({ window: { title: name }, rejectClose: false, content: `<p>${label} was started and never confirmed. Did it happen?</p>`,
        buttons: [{ action: "yes", label: "Yes — mark it done" }, { action: "no", label: "No — place it now" }] })).catch(() => null);
    return answer === "yes" || answer === "no" ? answer : null;
}

// The GM's press on one choice: reserved on the card first, placed, then marked done (or freed again when it didn't move).
// strikeSince(actorUuid, at) → { outcome, target } of its Strike since the card, or null (live.js's record of Strikes).
export async function pressMove(message, state, data, { pick, strikeFor = () => null } = {}) {
    const index = Number(data.group);
    const key = `${message.id}:${index}`;
    if (busy.has(key)) throw new Error("That move is being placed.");
    busy.add(key);
    try {
        const current = savedCard(message) ?? state;
        const group = current.moves?.[index];
        const choice = group?.choices?.[Number(data.choice)];
        if (!group || !choice) throw new Error("That move isn't on this card.");
        if (group.done === true) throw new Error("That move was already made.");
        if (held(group.done) && !group.done.uncertain) throw new Error("That move is being placed.");
        const token = await fromUuid(current.source.tokenUuid);
        if (!token || token.actor?.uuid !== current.source.actorUuid) throw new Error("Its token isn't on the scene, or is another creature now.");
        const settled = unsettled(group.done) ? await settle(current.ability.name, "That move") : "no";
        if (!settled) throw new Error("That move is still unsettled — answer Yes or No.");
        if (settled === "yes") {
            if (!await save(message, { ...current, moves: current.moves.map((each, at) => (at === index ? { ...each, done: true } : each)) }, (card) => card?.moves?.[index]?.done === true)) ui.notifications?.warn?.("The card couldn't be marked — note that move as made.");
            return null;
        }
        // (Astra's move review: bound to its Strike — a move before it only until it's made; after it only once it's made (a hit where the
        // text needs one), at the creature it's aimed at.)
        // (Astra's move rechecks: this use's own Strike — recorded against the use itself, never matched by time; none recorded is no Strike.)
        const seen = current.useId ? strikeFor(current.useId) : null;
        const struck = seen && seen.from === current.source.tokenUuid && (!current.strike || (seen.weapon && seen.weapon.toLowerCase() === String(current.strike).toLowerCase())) ? seen : null;
        const bound = current.targets?.[0] ?? null;
        if (group.when === "before" && struck) throw new Error("Its Strike was already made — this move came before it. Move it by hand if it truly hadn't.");
        if (group.when === "after") {
            const fits = struck && (group.needs !== "hit" || ["success", "criticalSuccess"].includes(struck.outcome)) && (!bound?.actorUuid || !struck.target || struck.target === bound.actorUuid);
            if (!fits && !await confirms(current.ability.name, group.needs === "hit" ? "No hit with its Strike was seen since this card. Did its Strike hit?" : "No Strike was seen since this card. Did it make its Strike?")) return null;
        }
        let near = null;
        if (group.near === "target") {
            near = bound?.tokenUuid ? await fromUuid(bound.tokenUuid) : null;
            if (!near || near.actor?.uuid !== bound.actorUuid) throw new Error("Its target isn't on the scene, or is another creature now.");
        }
        const reserve = (mark) => ({ ...current, moves: current.moves.map((each, at) => (at === index ? { ...each, done: mark } : each)) });
        const mark = { by: game.user?.id ?? null, at: Date.now(), from: spot(token) };
        if (!await save(message, reserve(mark), (card) => card?.moves?.[index]?.done?.at === mark.at)) throw new Error("The card couldn't be saved, so nothing was moved.");
        const landed = choice.manual ? await confirms(current.ability.name, `${choice.label}: has it moved?`) : await placeToken(token, choice, { pick, actorUuid: current.source.actorUuid, near });
        if (landed === "unsure") {
            await save(message, reserve({ ...mark, uncertain: true }), (card) => card?.moves?.[index]?.done?.uncertain === true);
            return null;
        }
        if (!landed) {
            await save(message, reserve(false), (card) => card?.moves?.[index]?.done === false);
            return null;
        }
        const next = { ...reserve(true), results: [...(current.results ?? []), `${choice.label}: done.`] };
        if (!await save(message, next, (card) => card?.moves?.[index]?.done === true)) ui.notifications?.warn?.(`${token.name} moved, but the card couldn't be marked — don't press it again.`);
        return next;
    } finally {
        busy.delete(key);
    }
}

// Unified Timeline: after its save card is applied, itself (always) and the creature (on a failure, or willing) — each teleported once.
export async function pressTeleport(message, state, data, { pick } = {}) {
    const who = data.who === "target" ? "target" : "self";
    const key = `${message.id}:teleport:${who}`;
    if (busy.has(key)) throw new Error("That teleport is being placed.");
    busy.add(key);
    try {
        const current = savedCard(message) ?? state;
        const spec = current.plan?.teleportAfter;
        if (!spec) throw new Error("This card has no teleport.");
        if (current.teleported?.[who] === true) throw new Error("That teleport was already made.");
        if (held(current.teleported?.[who]) && !current.teleported[who].uncertain) throw new Error("That teleport is being placed.");
        const row = current.targets?.[0];
        const actorUuid = who === "self" ? current.source.actorUuid : row?.actorUuid;
        const token = await fromUuid(who === "self" ? current.source.tokenUuid : row?.tokenUuid);
        if (!token || !actorUuid || token.actor?.uuid !== actorUuid) throw new Error("Its token isn't on the scene, or is another creature now.");
        const settled = unsettled(current.teleported?.[who]) ? await settle(current.ability.name, "That teleport") : "no";
        if (!settled) throw new Error("That teleport is still unsettled — answer Yes or No.");
        if (settled === "yes") {
            if (!await save(message, { ...current, teleported: { ...(current.teleported ?? {}), [who]: true } }, (card) => card?.teleported?.[who] === true)) ui.notifications?.warn?.("The card couldn't be marked — note that teleport as made.");
            return null;
        }
        // (Astra's move review: "An unwilling creature can resist" — a willing one goes without its save.)
        // (Astra's move recheck: a willing creature rolls nothing — its button there before any save.)
        if (who === "target" && !(current.status === "applied" && ["failure", "criticalFailure"].includes(row?.degree)) && !await confirms(current.ability.name, row?.degree ? `${row?.name ?? "It"} resisted. Is it willing to be teleported anyway?` : `Is ${row?.name ?? "it"} willing to be teleported (no save)?`)) throw new Error("It resisted the teleport.");
        const reserve = (mark) => ({ ...current, teleported: { ...(current.teleported ?? {}), [who]: mark } });
        const mark = { by: game.user?.id ?? null, at: Date.now(), from: spot(token) };
        if (!await save(message, reserve(mark), (card) => card?.teleported?.[who]?.at === mark.at)) throw new Error("The card couldn't be saved, so nothing was moved.");
        const landed = await placeToken(token, { label: `${current.ability.name}: teleport`, feet: spec.feet, action: "blink" }, { pick, actorUuid, safe: who === "target" ? "Is that square safe for it — not hazardous terrain, and somewhere it can stand?" : null });
        if (landed === "unsure") {
            await save(message, reserve({ ...mark, uncertain: true }), (card) => card?.teleported?.[who]?.uncertain === true);
            return null;
        }
        if (!landed) {
            await save(message, reserve(false), (card) => card?.teleported?.[who] === false);
            return null;
        }
        const next = reserve(true);
        if (!await save(message, next, (card) => card?.teleported?.[who] === true)) ui.notifications?.warn?.(`${token.name} moved, but the card couldn't be marked — don't press it again.`);
        return next;
    } finally {
        busy.delete(key);
    }
}

// (Astra's move rechecks: "Steps and then makes a … Strike" — its rider only when the move its card required came first.) The use's own move
// card, by its message id: true when every required move before its Strike was made; a card missing (never posted, deleted) is not.
export function requiredMovesMade(cardId) {
    const card = cardId ? globalThis.game?.messages?.get?.(cardId)?.flags?.[ID]?.card : null;
    return Boolean(card?.kind === "move" && card.moves.every((group) => !group.required || group.when !== "before" || group.done === true));
}
