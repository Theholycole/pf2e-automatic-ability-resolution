// Keep a distinction between the point picked by the GM, the creature hit,
// and the source. All three can be the centre of different printed areas.
export function fieldReading(item, actor, base, none) {
    const text = item.system?.description?.value ?? "";
    if (!/shoots the bomb|makes a Jax Strike|field of perfect calm|painting his face|Communicate from Beyond|clamp over the triggering|gain control over a zombie|queen transfers her consciousness|ends their Hypnotic Stare/i.test(text)) return null;
    const turn = { mode: "fixed", value: 1, unit: "rounds", expiry: "turn-start", anchor: "source-turn" };
    const row = (slug, value) => ({ ...none(), effects: [{ kind: "condition", slug, value, duration: null }] });
    const words = line => ({ ...none(), manualInstructions: [line] });
    const save = (fieldAction, statistic, dc, failure, criticalFailure = failure, extra = {}) => ({
        ...base(item), fieldAction, trigger: { event: "use" }, lockTargets: true, showNotes: true, notes: [],
        targeting: { target: "1 creature", range: null, area: null },
        resolution: { kind: "save", sharedDamage: null,
            check: { roll: "save", statistic, basic: false, against: { dc: "fixed", value: Number(dc) } },
            outcomes: { criticalSuccess: none(), success: none(), failure, criticalFailure } }, ...extra
    });
    const area = (type, value) => ({ target: null, range: null, area: { type, value: +value } });
    const toss = text.match(/loaded firearm.*point within (\d+) feet.*shoots the bomb.*burst\|distance:(\d+).*@Check\[reflex\|dc:(\d+)\].*splash and persistent damage/is);
    if (toss) {
        const bomb = actor?.items?.find?.(i => /alchemist['’]s fire/i.test(i.name) && i.system?.splashDamage?.value);
        const persistent = bomb?.system?.description?.value?.match(/(\d+(?:d\d+)?) persistent fire damage/i)?.[1];
        const splash = Number(bomb?.system.splashDamage.value);
        if (!persistent || !(splash > 0)) return null;
        const burn = { ...none(), damage: { mode: "formulas", rollScope: "outcome",
            formulas: [{ formula: splash + "[splash,fire]" }, { formula: persistent + "[persistent,fire]" }] } };
        return save("toss", "reflex", toss[3], burn, burn, { targeting: area("burst", toss[2]), within: +toss[1],
            notes: [bomb.name + ". Splash and persistent damage only. Account for the bomb and ammunition on the sheet."] });
    }
    const howl = text.match(/rolled initiative.*hasn't acted.*makes a Jax Strike against a foe within (\d+) feet.*On a hit.*emanation\|distance:(\d+).*centered on the target hit.*@Check\[will\|dc:(\d+)\].*Frightened (\d+)/is);
    if (howl) {
        const fear = row("frightened", +howl[4]);
        return { builtin: "strike-activity", strike: "Jax", strikeRanged: true, bound: true, bindTarget: true, howl: true,
            actions: item.system.actions?.value ?? 1, recipient: { count: 1, enemy: true, within: +howl[1] },
            onHit: { damage: [], conditions: [], save: save("howl", "will", howl[3], fear, fear, { targeting: area("emanation", howl[2]) }) } };
    }
    const calm = text.match(/field of perfect calm.*emanation\|distance:(\d+).*@Check\[will\|dc:(\d+)\].*hostile actions for 1 round.*increases its drained value by 1.*drained value is 3/is);
    if (calm) {
        const peaceful = { ...none(), noteEffects: [{ label: "Calm", text: "Cannot take hostile actions.", duration: turn }] };
        return save("calm", "will", calm[2], peaceful, peaceful, { targeting: { ...area("emanation", calm[1]), around: true } });
    }
    const revel = text.match(/last action reduced a creature to 0 HP.*painting his face.*Quickened.*end of his next turn.*only to Strike.*Non-worshippers.*@Check\[will\|dc:(\d+)\].*Frightened (\d+).*Frightened (\d+)/is);
    if (revel) return save("revel", "will", revel[1], row("frightened", +revel[2]), row("frightened", +revel[3]),
        { targeting: { target: "witnesses who do not worship Zagresh", area: null, range: null }, notes: ["The extra action can only be used to Strike."] });

    const beyond = text.match(/creature within (\d+) feet attempts to Communicate from Beyond.*@Check\[will\|dc:(\d+)\].*activity is disrupted/is);
    const stifle = text.match(/in the swarm's space.*verbal component.*linguistic or vocal traits.*clamp over the triggering.*@Check\[reflex\|dc:(\d+)\].*triggering action is disrupted/is);
    if (beyond || stifle) {
        const event = beyond ? "beyond" : "stifle";
        const disrupted = words(beyond ? "Disrupt this attempt to Communicate from Beyond." : "Disrupt only the triggering action.");
        return save(event, beyond ? "will" : "reflex", beyond?.[2] ?? stifle[1], disrupted, disrupted, {
            trigger: { reaction: true, event }, targeting: { target: "the triggering creature", area: null, range: null },
            recipient: { count: 1, within: beyond ? +beyond[1] : 0 },
            question: beyond ? "Is this an attempt to Communicate from Beyond?" : "Is this spell verbal or this action linguistic or vocal?"
        });
    }
    const zombie = text.match(/control over a zombie.*within (\d+) feet.*mindless.*@Check\[will\|dc:(\d+)\].*avoid it being controlled.*higher modifier.*immune for (\d+) hours.*up to (\d+) zombies/is);
    if (zombie) {
        const control = row("controlled", null);
        return save("command", "will", zombie[2], control, control, { recipient: { count: 1, within: +zombie[1] },
            trigger: { event: "use", immunity: { scope: "target", against: "source", degrees: ["success","criticalSuccess"], duration: { value: +zombie[3], unit: "hours" } } },
            notes: ["At most " + zombie[4] + " zombies. Choose which to release if necessary. End control when either creature is destroyed."] });
    }
    const queen = text.match(/queen transfers her consciousness.*body of any formian.*telepathy.*line of effect.*unwilling target.*@Check\[will\|dc:(\d+)\].*Stunned 1/is);
    if (queen) {
        const range = /telepathy (\d+) feet/i.exec(actor?.system?.details?.languages?.details ?? "") ?? actor?.items?.map?.(i => /telepathy (\d+) feet/i.exec(i.name)).find(Boolean);
        if (!range) return null;
        const possession = { ...none(), noteEffects: [{ label: "Possessed", text: "The queen senses and speaks through this body and can use her own mental skill modifiers." }],
            manualInstructions: ["Make the queen's body unconscious. She still senses damage to it."] };
        return save("possess", "will", queen[1], possession, possession, { recipient: { count: 1, within: +range[1] },
            notes: ["Return as a free action. On death or planar separation return immediately and apply stunned 1 to the queen. End the possession and unconsciousness together."] });
    }
    const memory = text.match(/ends their Hypnotic Stare ability early.*@Check\[will\|dc:(\d+)\].*forget any hostile activities/is);
    if (memory) return { builtin: "end-stare", dc: +memory[1] };
    return null;
}
