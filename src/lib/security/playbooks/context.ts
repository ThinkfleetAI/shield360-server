import { AsyncLocalStorage } from "async_hooks";

// SHIELD: SOAR playbooks — loop protection. While a run's step acts, the run
// is known here: a case the step opens, or an alert its action raises, never
// starts another playbook run (case → playbook → case …). Promises started
// inside the step carry it, awaited or not.

export type PlaybookOrigin = { playbookId: string; runId: string };

const storage = new AsyncLocalStorage<PlaybookOrigin>();

export const withPlaybookOrigin = <T>(origin: PlaybookOrigin, work: () => Promise<T>): Promise<T> => storage.run(origin, work);

/** The run whose step is acting now, or null. */
export const currentPlaybookOrigin = (): PlaybookOrigin | null => storage.getStore() ?? null;
