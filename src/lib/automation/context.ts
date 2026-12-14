import { AsyncLocalStorage } from "async_hooks";

// SHIELD: automation workflows — loop protection. While a run's step acts, the
// run is known here, so an alert that action raises (stopping an agent raises
// the kill switch's alert) is seen as the workflow's own doing: it never
// triggers the workflow that caused it, and a run it does start is marked one
// level deep, whose own actions trigger nothing (AUTOMATION_LIMITS.maxDepth).
// Promises started inside the step carry it, awaited or not.

export type RunOrigin = { workflowId: string; runId: string; depth: number };

const storage = new AsyncLocalStorage<RunOrigin>();

export function withRunOrigin<T>(origin: RunOrigin, work: () => Promise<T>): Promise<T> {
	return storage.run(origin, work);
}

/** The run whose step is acting now, or null. */
export function currentRunOrigin(): RunOrigin | null {
	return storage.getStore() ?? null;
}
