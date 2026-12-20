// (2026-12-20: a placed area's distance from its creature, and its range kept — a Player's vial landed 100 feet off on a 20-foot range.)
import test from "node:test";
import assert from "node:assert/strict";
import { placedDistance, placedInRange } from "../src/live/zones.js";

const grid = { size: 100, distance: 5 };
const token = { x: 500, y: 500, width: 1, height: 1 };

test("a burst's centre from the creature's nearest edge; a square's nearest point; others 0", () => {
    assert.equal(placedDistance({ type: "circle", x: 600, y: 600, radius: 100 }, token, grid), 0);
    assert.equal(placedDistance({ type: "circle", x: 1000, y: 500, radius: 100 }, token, grid), 20);
    assert.equal(placedDistance({ type: "circle", x: 1100, y: 500, radius: 100 }, token, grid), 25);
    assert.equal(placedDistance({ type: "circle", x: 1000, y: 1000, radius: 100 }, token, grid), 30);
    assert.equal(placedDistance({ type: "circle", x: -280, y: 0, radius: 200 }, token, grid), 50);
    assert.equal(placedDistance({ type: "rectangle", x: 700, y: 500, width: 200, height: 200 }, token, grid), 5);
    assert.equal(placedDistance({ type: "polygon", points: [] }, token, grid), 0);
    assert.equal(placedDistance({ type: "circle", x: 1000, y: 500 }, { ...token, width: 2, height: 2 }, grid), 15);
});

test("within range, or any without one", () => {
    const near = [{ type: "circle", x: 1000, y: 500 }];
    const far = [{ type: "circle", x: 1500, y: 500 }];
    assert.deepEqual([placedInRange(near, token, grid, 20), placedInRange(far, token, grid, 20), placedInRange(far, token, grid, null)], [true, false, true]);
});
