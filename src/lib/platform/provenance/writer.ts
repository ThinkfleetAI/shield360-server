import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { priceSpanAttributes, priceTableFor } from "@/lib/platform/otlp/enrich/pricing";
import { type ProvenanceRecord, recordHash } from "@/lib/platform/provenance/record";
import { appendToChain } from "@/lib/platform/provenance/ledger";

// SHIELD: activity provenance — writing records into the tenant's database.
//
// Records whose model call carried token counts but no cost are priced from
// the tenant's own model prices first (the same rules as pricing at ingest).
// Records are then appended to the tenant's hash chain (ledger.ts), which
// gives each its seq, record hash and chain hash. Called from the pod's
// background queue (queue.ts), which coalesces the many small batches hooks
// produce and runs one write per tenant at a time.

async function priced(tenantId: string, records: ProvenanceRecord[]): Promise<ProvenanceRecord[]> {
	const unpriced = records.filter((r) => !r.costUsd && r.model && (r.inputTokens || r.outputTokens) && r.actionType !== "other");
	if (!unpriced.length) return records;
	const prices = await priceTableFor(tenantId).catch(() => []);
	if (!prices.length) return records;
	return records.map((r) => {
		if (!unpriced.includes(r)) return r;
		const attrs: Record<string, string> = {
			"gen_ai.request.model": r.model,
			"gen_ai.usage.input_tokens": String(r.inputTokens),
			"gen_ai.usage.output_tokens": String(r.outputTokens),
			...(r.provider ? { "gen_ai.provider.name": r.provider } : {}),
			...(r.source === "coding_agent" && r.sessionId ? { "coding_agent.session.id": r.sessionId } : {}),
		};
		if (!priceSpanAttributes(attrs, prices)) return r;
		const next = { ...r, costUsd: Number(attrs["gen_ai.usage.cost"]) || 0 };
		return { ...next, recordHash: recordHash(next) };
	});
}

export async function writeProvenance(tenantId: string, records: ProvenanceRecord[]): Promise<void> {
	if (!isValidTenantId(tenantId)) throw new Error("Refusing to write provenance without a tenant.");
	// Never across tenants, whatever a caller built.
	const own = records.filter((r) => r.tenantId === tenantId);
	if (!own.length) return;
	await appendToChain(tenantId, await priced(tenantId, own));
}
