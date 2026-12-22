// Re-review 12-22 (Claude): fixes from the suite re-review.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const probe = (hide) => JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL("./hidden-check-probe.fixture.mjs", import.meta.url))], { env: { ...process.env, HIDE: hide } }).toString().trim().split("\n").at(-1));

test("a hidden creature's check against a target (Shove) is rolled for the GM alone, not publicly", () => {
    const [roll] = probe("source");
    assert.equal(roll.messageMode, "gm");
    assert.equal(roll.rollMode, "gmroll");
});

test("a hidden target: the roll the GM's alone, and its DC not named after it", () => {
    const [roll] = probe("target");
    assert.equal(roll.messageMode, "gm");
    assert.doesNotMatch(roll.dcLabel, /Hero/);
});

test("an ability used from the sheet on the active GM's client takes the targets of whoever used it", async () => {
    const source = (await import("node:fs")).readFileSync(new URL("../scripts/live.js", import.meta.url), "utf8");
    const body = source.slice(source.indexOf("async function cardForAbility"), source.indexOf("export async function playAbility"));
    assert.match(body, /authorTargets\(message/);
    assert.match(body, /return playAbility\(item, plan, sourceToken, targets\);/);
});

test("the API is published before the basic actions load", async () => {
    const source = (await import("node:fs")).readFileSync(new URL("../scripts/main.js", import.meta.url), "utf8");
    const ready = source.slice(source.indexOf('Hooks.once("ready"'));
    assert.ok(ready.indexOf("module.api =") < ready.indexOf("await loadBasicActions()"));
});

test("a secret-trait check's card is the GMs' (whispered), with a public line that it was used", async () => {
    const source = (await import("node:fs")).readFileSync(new URL("../scripts/live.js", import.meta.url), "utf8");
    assert.match(source, /const secret = gmOnly \|\| hiddenSource \|\| tokens\.some\(hiddenTokenOf\) \|\| secretTrait;/);
    assert.match(source, /rolled in secret by the GM\./);
});

test("card controls wrap on a narrow chat", async () => {
    const source = (await import("node:fs")).readFileSync(new URL("../scripts/live.js", import.meta.url), "utf8");
    assert.match(source, /\.aar-controls \{ display: flex; flex-wrap: wrap;/);
});

test("Astra's 12-22 recheck 3: a player's use with nothing targeted stays without targets; the GM's own use reads the GM's", async () => {
    const { authorTargets } = await import("../scripts/live.js");
    const gm = { id: "gm", targets: new Set(["Ally"]) };
    assert.deepEqual(authorTargets({ author: { id: "p", targets: new Set() } }, gm), []);
    assert.deepEqual(authorTargets({ author: { id: "p", targets: new Set(["Foe"]) } }, gm), ["Foe"]);
    assert.equal(authorTargets({ author: gm }, gm), null);
    const source = (await import("node:fs")).readFileSync(new URL("../scripts/live.js", import.meta.url), "utf8");
    const body = source.slice(source.indexOf("async function cardForAbility"), source.indexOf("export async function playAbility"));
    assert.match(body, /authorTargets\(message, game\.user\)/);
    assert.doesNotMatch(body, /\.length \? \w+ : null/);
});
