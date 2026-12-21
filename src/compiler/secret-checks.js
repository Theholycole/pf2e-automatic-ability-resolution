// Read the paired checks together. A Seek by itself doesn't establish a ruse.
export function secretCheck(item) {
    const text = item.system?.description?.value ?? "";
    const plan = (kind, fields = {}) => ({ builtin: "secret-check", kind, ...fields });
    if (/repeats up to twelve words.*last week.*@Check\[deception\|defense:perception\].*indistinguishable/is.test(text)) return plan("words");
    if (/one-handed firearm.*free hand.*perception\|against:crafting.*successful Crafting check.*automatically misfires/is.test(text)) return plan("sabotage");
    if (/next action.*verbal component.*cover or greater cover.*@Check\[stealth\].*Perception DC/is.test(text)) return plan("verbal");
    if (/@Check\[deception\] check against listeners['’] Will DC/i.test(text)
        && /\+4 bonus to this Deception check.*at least 10 minutes.*last 24 hours/i.test(text)) {
        const native = item.system.rules?.some(r => r.key === "FlatModifier" && [r.selector].flat().join() === "deception"
            && r.value === 4 && r.predicate?.includes?.("sound-mimicry"));
        return plan("mimic", { native: !!native });
    }
    if (/takes any damage.*falls .*\{Prone\}.*\{Seek\}.*@Check\[perception\|against:performance\|rollerRole:target\|traits:secret\].*see through the ruse/is.test(text))
        return plan("dramatic", { condition: "prone" });
    const feign = text.match(/reduced below (\d+) HP.*\{Off-Guard\}.*any other action ends the ruse.*@Check\[perception\|dc:(\d+)\|[^\]]*action:seek\].* or @Check\[medicine\|dc:(\d+)\|[^\]]*action:recall-knowledge\]/is);
    if (feign) return plan("feign", { condition: "off-guard", below: +feign[1], seek: +feign[2], medicine: +feign[3] });
    if (/@Check\[perception\] check against the Deception DC or Will DC, whichever is higher, of a creature .*can see.*notable detail.*can't do so again for 1 day/is.test(text))
        return plan("size-up", { seconds: 86400 });
    return null;
}
