// (2026-12-20, Astra's full Ability review standards 5) An open card still waiting, looked up in the whole chat log by what it's for —
// its source, recipient and trigger window — never only the last few dozen messages, so a busy chat can't hide one and duplicate it.
// The log is the record: after a reload the same lookup finds the same cards. Newest first; this module's flagged messages only.
const MODULE_ID = "pf2e-automatic-ability-resolution";

export function openCard(match) {
    const messages = game.messages?.contents ?? [...(game.messages?.values?.() ?? [])];
    for (let index = messages.length - 1; index >= 0; index--) {
        const flags = messages[index]?.flags?.[MODULE_ID];
        if (flags && match(flags, messages[index])) return messages[index];
    }
    return null;
}
