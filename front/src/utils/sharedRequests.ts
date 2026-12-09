// One in-flight request per id, shared by every caller asking for the same id. A request retired
// by cancel() resolves to null instead of rejecting, so callers treat it as "no result" without
// having to tell an abort apart from an empty response. Rejections from a live request propagate.
export function createSharedRequests<T>() {
  const pending = new Map<string, { controller: AbortController; promise: Promise<T | null> }>();

  function share(id: string, start: (signal: AbortSignal) => Promise<T | null>): Promise<T | null> {
    const existing = pending.get(id);
    if (existing) return existing.promise;

    const controller = new AbortController();
    const promise = start(controller.signal)
      .catch((error: unknown) => {
        if (controller.signal.aborted) return null;
        throw error;
      })
      .finally(() => {
        if (pending.get(id)?.controller === controller) pending.delete(id);
      });
    pending.set(id, { controller, promise });
    return promise;
  }

  function cancel(id: string): void {
    const request = pending.get(id);
    if (!request) return;
    pending.delete(id);
    request.controller.abort();
  }

  function cancelAll(): void {
    const requests = [...pending.values()];
    pending.clear();
    for (const request of requests) request.controller.abort();
  }

  return { share, cancel, cancelAll };
}
