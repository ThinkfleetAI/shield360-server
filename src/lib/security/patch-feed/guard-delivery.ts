import prisma from "@/lib/prisma";
import { SDK_GUARD_LAYER } from "./exposure";
import { MAX_GUARDS, type CveGuardRule } from "./guards";
import { guardPreviousOf } from "./protect";

// SHIELD: virtual patching — CVE function guards, delivery. An app's signed
// config (rules/serve.ts raspWithRules, then rasp/config.ts) carries the
// guards of the sdk_guard records in force for that app in that environment,
// after the sink rules, in their own cap of 256 (sdk/rasp/README.md "Sink
// rules"). A record exists only for an app whose SDK reported a vulnerable
// version at runtime (protect-store.ts plans it from the exposure) and is
// retired once the app runs a fixed one (retire-run.ts), so guards reach
// only affected apps, and only while the protection is on. Every guard is
// checked again as it is read (protect.ts guardPreviousOf); a record whose
// mode is not monitor gives none.

/** Records read per app; far above what an app can hold in force. */
const MAX_RECORDS = 1000;

export type GuardRecordRow = { mode: string; previous: unknown };

/** The guards a set of records hands out: checked, one per id, oldest record first, at most 256. */
export function guardsOfRecords(rows: GuardRecordRow[], max = MAX_GUARDS): CveGuardRule[] {
	const out: CveGuardRule[] = [];
	const ids = new Set<string>();
	for (const row of rows) {
		if (row.mode !== "monitor") continue;
		for (const guard of guardPreviousOf(row.previous).guards) {
			if (out.length >= max) return out;
			if (ids.has(guard.id)) continue;
			ids.add(guard.id);
			out.push(guard);
		}
	}
	return out;
}

/** The guards one app's config carries now. Throws when the records cannot be read (the config route answers 503; the SDK keeps its config). */
export async function cveGuardsFor(databaseConfigId: string, app: string): Promise<CveGuardRule[]> {
	const rows = await prisma.virtualPatchProtection.findMany({
		where: { databaseConfigId, asset: app, layer: SDK_GUARD_LAYER, retiredAt: null },
		select: { mode: true, previous: true },
		orderBy: [{ createdAt: "asc" }, { id: "asc" }],
		take: MAX_RECORDS,
	});
	return guardsOfRecords(rows);
}
