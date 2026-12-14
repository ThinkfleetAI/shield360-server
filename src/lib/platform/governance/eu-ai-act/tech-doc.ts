// SHIELD: EU AI Act Art. 11 and Annex IV — the technical documentation pack.
//
// Pure. For one AI system: each Annex IV item, whether Shield360's own
// records evidence it (observed), a reference says where the document is
// (referenced), or neither (missing). The pack the route builds carries the
// records behind the observed items, so it can go to an assessor as it is, as
// JSON ready to lay out as a PDF. It is the organisation's documentation that
// satisfies Art. 11, not this pack: the pack gathers and lists what is there.

import { ANNEX_IV_ITEMS, ANNEX_IV_OBSERVABLE, type AnnexIvItem, type EuSystem } from "./types";

/** What Shield360 observed that speaks to the observable items, for one system. */
export type TechDocContext = {
	/** A current approved impact assessment of the system records its human oversight. */
	oversightAssessed: boolean;
	/** A current approved impact assessment of the system (its harms, mitigations and residual risk). */
	riskAssessed: boolean;
	/** Evaluations ran in the period. */
	evaluationsRunning: boolean;
	/** An agent test target was red-teamed recently. */
	redTeamed: boolean;
	/** Prompt-injection detection is on in some channel. */
	injectionOn: boolean;
	/** SHIELD: dataset registry — the datasets linked to the system are approved and complete (datasets/evidence.ts). */
	dataDocumented?: boolean;
};

export type AnnexIvState = "observed" | "referenced" | "missing";
export type AnnexIvRow = { item: AnnexIvItem; state: AnnexIvState; ref: string | null };

export function observed(item: AnnexIvItem, ctx: TechDocContext): boolean {
	switch (item) {
		case "2d":
			return !!ctx.dataDocumented;
		case "2e":
			return ctx.oversightAssessed;
		case "2g":
			return ctx.evaluationsRunning || ctx.redTeamed;
		case "2h":
			return ctx.injectionOn;
		case "5":
			return ctx.riskAssessed;
		default:
			return false;
	}
}

/** Every Annex IV item for the system, in Annex IV order. A reference wins over nothing; an observation over a reference. */
export function annexIvRows(system: Pick<EuSystem, "docRefs">, ctx: TechDocContext): AnnexIvRow[] {
	return ANNEX_IV_ITEMS.map((item) => {
		const ref = system.docRefs[item]?.trim() || null;
		const seen = (ANNEX_IV_OBSERVABLE as readonly string[]).includes(item) && observed(item, ctx);
		return { item, state: seen ? "observed" : ref ? "referenced" : "missing", ref };
	});
}

export const missingItems = (rows: AnnexIvRow[]) => rows.filter((r) => r.state === "missing").map((r) => r.item);
