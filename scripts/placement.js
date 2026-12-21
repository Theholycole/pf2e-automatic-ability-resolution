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

function squaresFor(token, feet) {
    const scene = token.parent;
    const size = scene?.grid?.size ?? 100;
    const rect = scene?.dimensions?.sceneRect ?? null;
    return placementSquares({ size, gridFeet: Number(scene?.grid?.distance) || 5, mover: { x: token.x, y: token.y, w: Number(token.width ?? 1) * size, h: Number(token.height ?? 1) * size }, feet, others: othersOf(token), bounds: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null });
}

// The GM's click on the canvas, as a square's top-left point; null for a right-click, Escape or two minutes without one.
function clickedSquare() {
    return new Promise((resolve) => {
        const stage = globalThis.canvas?.stage;
        if (!stage?.on) return resolve(null);
        let done = false;
        const finish = (value) => {
            if (done) return;
            done = true;
            stage.off?.("pointerdown", down);
            document.removeEventListener?.("keydown", key);
            clearTimeout(timer);
            resolve(value);
        };
        const down = (event) => {
            if (event?.button === 2) return finish(null);
            const point = event?.getLocalPosition ? event.getLocalPosition(stage) : event?.data?.getLocalPosition?.(stage);
            finish(point ? canvas.grid.getTopLeftPoint(point) : null);
        };
        const key = (event) => { if (event.key === "Escape") finish(null); };
        const timer = setTimeout(() => finish(null), 120000);
        stage.on("pointerdown", down);
        document.addEventListener?.("keydown", key);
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

// One move for one token: { label, feet, action ("blink", "jump", "walk"), rise?, step? } → true when it landed where the GM picked.
// pick: the square chooser (the canvas click; a test's own).
export async function placeToken(placed, move, { pick = clickedSquare } = {}) {
    const token = docOf(placed);
    if (!token?.parent) return warn("Its token isn't on a scene.");
    if (picking) return warn("Finish the move being placed first.");
    picking = true;
    try {
        const start = { x: token.x, y: token.y, elevation: Number(token.elevation ?? 0) };
        let squares = squaresFor(token, move.feet);
        if (!squares.length) return warn(`${token.name}: no clear square within ${move.feet} feet. Move it by hand, or not at all.`);
        show(squares);
        ui.notifications?.info?.(`${move.label} — ${token.name}: click a highlighted square (right-click or Escape to stop).`);
        for (;;) {
            const point = await pick(squares, token);
            if (!point) return warn(`${token.name} wasn't moved.`);
            // (Checked again now: the token where it was, the square still clear.)
            if (token.x !== start.x || token.y !== start.y) return warn(`${token.name} moved meanwhile — use the button again.`);
            squares = squaresFor(token, move.feet);
            show(squares);
            const refused = placementRefusal(squares, point, move.feet);
            if (refused) { warn(refused); continue; }
            const rise = await riseOf(move.rise ?? 0);
            if (rise === null) return warn(`${token.name} wasn't moved.`);
            const to = { x: point.x, y: point.y, ...(move.rise ? { elevation: start.elevation + rise } : {}) };
            try {
                await token.update({ ...to, action: move.action ?? "walk" }, { animate: move.action !== "blink", [ID]: move.step ? { step: true } : {} });
            } catch { /* Read back below. */ }
            if (token.x !== to.x || token.y !== to.y) return warn(`${token.name} couldn't be moved there. Move it by hand.`);
            return true;
        }
    } finally {
        hide();
        picking = false;
    }
}

// --- The move card: a strike-activity's Leap or Step, the GM's to place ---------------------------------------------------------------

// plan.moves: [{ when: "before" | "after", choices: [{ label, feet, action, rise?, step?, basicLeap? }] }] → its card, GM-only.
export async function postMoves({ item, plan, sourceToken }) {
    const token = docOf(sourceToken);
    if (!token?.uuid || !plan?.moves?.length) return null;
    const speed = Number(item.actor?.system?.movement?.speeds?.land?.value ?? item.actor?.system?.attributes?.speed?.value ?? item.actor?.attributes?.speed?.value) || 0;
    const moves = plan.moves.map((group) => ({ when: group.when, done: false, choices: group.choices.flatMap((choice) => moveChoices(choice, speed)) }));
    const state = { kind: "move", status: "applied", gmOnly: true, source: { tokenUuid: token.uuid, actorUuid: item.actor.uuid, name: token.name }, ability: { uuid: item.uuid, name: item.name }, targets: [], moves, plan: { moveCard: true }, results: [] };
    return ChatMessage.create({ speaker: { alias: "GM" }, whisper: ChatMessage.getWhisperRecipients("GM").map((user) => user.id), content: cardHTML(state), flags: { [ID]: { card: state } } });
}

// The GM's press on one choice: placed, its group done, the card saved.
export async function pressMove(message, state, data, { pick } = {}) {
    const group = state.moves?.[Number(data.group)];
    const choice = group?.choices?.[Number(data.choice)];
    if (!group || !choice) throw new Error("That move isn't on this card.");
    if (group.done) throw new Error("That move was already made.");
    const token = await fromUuid(state.source.tokenUuid);
    if (!token || token.actor?.uuid !== state.source.actorUuid) throw new Error("Its token isn't on the scene.");
    const landed = await placeToken(token, choice, { pick });
    if (!landed) return null;
    const moves = state.moves.map((each, index) => (index === Number(data.group) ? { ...each, done: true } : each));
    const next = { ...state, moves, results: [...(state.results ?? []), `${choice.label}: done.`] };
    await message.update({ content: cardHTML(next), [`flags.${ID}.card`]: next });
    return next;
}

// Unified Timeline: after its save card is applied, itself (always) and the creature (on a failure) — each teleported once.
export async function pressTeleport(message, state, data, { pick } = {}) {
    const spec = state.plan?.teleportAfter;
    if (!spec || state.status !== "applied") throw new Error("Apply the card first.");
    const who = data.who === "target" ? "target" : "self";
    if (state.teleported?.[who]) throw new Error("That teleport was already made.");
    const row = state.targets?.[0];
    if (who === "target" && !["failure", "criticalFailure"].includes(row?.degree)) throw new Error("It resisted the teleport.");
    const token = await fromUuid(who === "self" ? state.source.tokenUuid : row?.tokenUuid);
    if (!token) throw new Error("Its token isn't on the scene.");
    const landed = await placeToken(token, { label: `${state.ability.name}: teleport`, feet: spec.feet, action: "blink" }, { pick });
    if (!landed) return null;
    const next = { ...state, teleported: { ...(state.teleported ?? {}), [who]: true } };
    await message.update({ content: cardHTML(next), [`flags.${ID}.card`]: next });
    return next;
}
