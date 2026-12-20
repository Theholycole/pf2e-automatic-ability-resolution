// (2026-12-20, Astra's ability gameplay review: two views of one card each applied it, and two saves recorded at once kept only the second.)
// One card's writes, one at a time on this client: each waits for the one before it and reads the card fresh. The writes themselves go to
// the active GM (scripts/live.js asGM), so every client's presses end up in this one queue.
const QUEUES = new Map();
export function serially(key, task) {
    const id = key?.id ?? key;
    // (Nothing waiting: it starts at once, as it did before there was a queue.)
    const before = QUEUES.get(id);
    let run;
    if (before) run = before.then(task);
    else {
        try {
            run = Promise.resolve(task());
        } catch (error) {
            run = Promise.reject(error);
        }
    }
    const tail = run.catch(() => {});
    QUEUES.set(id, tail);
    tail.then(() => {
        if (QUEUES.get(id) === tail) QUEUES.delete(id);
    });
    return run;
}
