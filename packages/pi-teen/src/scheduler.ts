/** Run a queue with global and per-profile caps, without head-of-line blocking. */
export async function runProfileQueue<T>(
 items: T[],
 concurrency: number,
 profile: (item: T) => string,
 limit: (item: T) => number,
 run: (item: T, sequence: number) => Promise<void>,
): Promise<void> {
 if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error('Invalid global concurrency');
 const queue = items.map(item => {
  const cap = limit(item);
  if (!Number.isInteger(cap) || cap < 1) throw new Error('Invalid profile concurrency');
  return { item, key: profile(item), cap };
 });
 const activeByProfile = new Map<string, number>();
 let active = 0;
 let sequence = 0;
 let failed = false;
 let failure: unknown;
 await new Promise<void>((resolveAll, rejectAll) => {
  const schedule = () => {
   while (!failed && active < concurrency && queue.length) {
    const index = queue.findIndex(x => (activeByProfile.get(x.key) ?? 0) < x.cap);
    if (index < 0) break;
    const [entry] = queue.splice(index, 1);
    active++;
    activeByProfile.set(entry.key, (activeByProfile.get(entry.key) ?? 0) + 1);
    const seq = ++sequence;
    void Promise.resolve().then(() => run(entry.item, seq)).catch(err => {
     if (!failed) { failed = true; failure = err; }
    }).finally(() => {
     active--;
     activeByProfile.set(entry.key, (activeByProfile.get(entry.key) ?? 1) - 1);
     schedule();
    });
   }
   if (!active && (failed || !queue.length)) {
    if (failed) rejectAll(failure); else resolveAll();
   }
  };
  schedule();
 });
}
