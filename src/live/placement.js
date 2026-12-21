// (Follow-up audit C3-move-manual, 2026-12-20) Where a token may land when it Leaps, Steps or teleports a printed distance: the squares
// within that many feet of where it stands (PF2e's 5-10 diagonals), inside the scene, its whole space clear of other creatures. Pure; the
// Foundry side (scripts/placement.js) shows them, takes the GM's click and moves the token.

// The feet a token moves between two top-left points: squares across and down, every second diagonal 10 feet.
export function moveFeet(from, to, size, gridFeet = 5) {
    const across = Math.round(Math.abs(to.x - from.x) / size);
    const down = Math.round(Math.abs(to.y - from.y) / size);
    return (Math.max(across, down) + Math.floor(Math.min(across, down) / 2)) * gridFeet;
}

const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

// includeOrigin: its own square too (a Leap up).
// mover { x, y, w, h } in pixels; others: the other creatures' spaces { x, y, w, h }; bounds { x, y, width, height }: the scene's area.
// The landing squares, nearest first: [{ x, y, feet }].
export function placementSquares({ size, gridFeet = 5, mover, feet, others = [], bounds = null, includeOrigin = false }) {
    const steps = Math.floor(Number(feet) / gridFeet);
    const squares = [];
    if (!(steps >= 0) || !size || (!steps && !includeOrigin)) return squares;
    for (let across = -steps; across <= steps; across++) {
        for (let down = -steps; down <= steps; down++) {
            // (Astra's move review: a Leap with height can go straight up — its own square then.)
            if (!across && !down && !includeOrigin) continue;
            const spot = { x: mover.x + across * size, y: mover.y + down * size };
            const moved = moveFeet(mover, spot, size, gridFeet);
            if (moved > feet) continue;
            const space = { ...spot, w: mover.w, h: mover.h };
            if (bounds && (space.x < bounds.x || space.y < bounds.y || space.x + space.w > bounds.x + bounds.width || space.y + space.h > bounds.y + bounds.height)) continue;
            if (others.some((other) => overlaps(space, other))) continue;
            squares.push({ ...spot, feet: moved });
        }
    }
    return squares.sort((a, b) => a.feet - b.feet || a.y - b.y || a.x - b.x);
}

// Why a picked square won't do, or null: one of the squares, still.
export function placementRefusal(squares, point, feet) {
    if (!point) return "No square was picked.";
    return squares.some((square) => square.x === point.x && square.y === point.y) ? null : `That square isn't a clear space within ${feet} feet.`;
}

// A move's choices for the creature, read at play: its basic Leap from its Speed ("up to 10 feet horizontally if your Speed is at least
// 15 feet, or up to 15 feet … at least 30 feet"; "up to 3 feet vertically and 5 feet horizontally"), a Step's 5 feet, a printed Leap or
// teleport as written.
export function moveChoices(option, speed) {
    if (option.basicLeap) {
        const land = Number(speed) || 0;
        return [
            ...(land >= 15 ? [{ label: `Leap: up to ${land >= 30 ? 15 : 10} feet across`, feet: land >= 30 ? 15 : 10, action: "jump" }] : []),
            { label: "Leap up: 5 feet across, up to 3 feet up", feet: 5, rise: 3, action: "jump" }
        ];
    }
    return [option];
}
