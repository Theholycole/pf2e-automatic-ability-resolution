import test from "node:test";
import assert from "node:assert/strict";

import { damageWords, placementSnap, zoneRegion } from "../src/live/zones.js";

// (2026-12-20, the item module's Volatile Vial in Foundry.)
test("a placed burst snaps to a grid intersection; a square by its size", () => {
    const grid = { size: 100, distance: 5 };
    const token = { id: "t", x: 0, y: 0, width: 1, height: 1 };
    const shape = (area) => zoneRegion({ name: "Vial", zone: { area, centre: "placed" }, token, grid, moduleId: "m", flags: {} }).data.shapes[0];
    assert.equal(placementSnap(shape({ type: "burst", value: 5 }), 100), "vertex");
    assert.equal(placementSnap(shape({ type: "burst", value: 10 }), 100), "vertex");
    assert.equal(placementSnap(shape({ type: "square", value: 5 }), 100), "center");
    assert.equal(placementSnap(shape({ type: "square", value: 10 }), 100), "vertex");
    assert.equal(placementSnap(shape({ type: "square", value: 15 }), 100), "center");
    assert.equal(placementSnap(shape({ type: "cone", value: 15 }), 100), null);
    assert.equal(placementSnap(null, 100), null);
});

test("the card's damage words follow each entry's when", () => {
    assert.equal(damageWords([{ when: "start", formulas: ["8[fire]"] }]), "damage at the start of a turn inside");
    assert.equal(damageWords([{ when: "end", formulas: ["1d6"] }]), "damage at the end of a turn inside");
    assert.equal(damageWords([{ when: "start" }, { when: "end" }, { when: "start" }]), "damage at the start of a turn inside and at the end of a turn inside");
    assert.equal(damageWords([]), null);
    assert.equal(damageWords(undefined), null);
});
