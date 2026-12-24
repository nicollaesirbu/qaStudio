// Bound simultaneous requests in the local worker. Waiters do not send anything
// to the provider. A completed or failed request is never resubmitted here.
export function providerCapacity(limit: number) {
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw Error("Invalid provider capacity");
  let used = 0;
  type Waiter = { grant: () => void };
  const pending = new Set<Waiter>();
  const release = () => {
    const next = pending.values().next().value;
    if (next) next.grant();
    else used--;
  };
  return async function request<T>(signal: AbortSignal, run: () => Promise<T>) {
    signal.throwIfAborted();
    if (used < limit) used++;
    else
      await new Promise<void>((resolve, reject) => {
        const cancel = () => {
          pending.delete(entry);
          reject(Error("Codex request cancelled."));
        };
        const entry = {
          grant() {
            pending.delete(entry);
            signal.removeEventListener("abort", cancel);
            resolve();
          },
        };
        pending.add(entry);
        signal.addEventListener("abort", cancel, { once: true });
      });
    try {
      signal.throwIfAborted();
      return await run();
    } finally {
      release();
    }
  };
}
