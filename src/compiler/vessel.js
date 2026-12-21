// Some printings give the Athletics DC only in prose. When both values
// appear, require them to agree instead of silently choosing one.
export function vesselReading(item) {
    const html = item.system?.description?.value ?? "";
    if (!/capsize an (?:adjacent )?aquatic vessel/i.test(html)) return null;
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replaceAll("’", "'").trim();
    const check = text.match(/must succeed at an? @Check\[athletics(?:\|dc:(\d+))?(?:\|name:[^\]]+)?\] check(?: with a DC of (\d+))?(.*?) or the pilot's Sailing Lore DC, whichever is higher\.$/i);
    if (!check || (check[1] && check[2] && check[1] !== check[2])) return null;
    const base = Number(check[1] ?? check[2]);
    if (!Number.isInteger(base) || base <= 0) return null;
    const prefix = text.slice(0, check.index);
    const plan = { builtin: "capsize", base, traits: [...(item.system.traits?.value ?? [])] };
    if (/capsize an aquatic vessel of Medium size or smaller that they're on or adjacent to\. They $/i.test(prefix) && !check[3])
        return { ...plan, limit: "medium", aboard: true, step: 0 };
    const normal = /capsize an (?:adjacent aquatic vessel of (?:its|their) size or smaller|aquatic vessel of (?:its|her) size or smaller that (?:it's|she's) adjacent to)\. (?:It|She|The [\w -]+) $/i;
    const reduction = check[3].match(/^ \((?:reduced|reduce the DC) by (\d+) for each size smaller(?: the vessel is)?(?: than the [\w -]+)?\)$/i);
    if (!normal.test(prefix) || !reduction) return null;
    return { ...plan, limit: "self", aboard: false, step: Number(reduction[1]) };
}
