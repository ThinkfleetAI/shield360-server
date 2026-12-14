import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { costPerOutcome, exportProvenance, exportProvenanceSeqRange, MAX_EXPORT, parseProvenanceFilters, parseProvenanceWindow, provenanceCsv } from "@/lib/platform/provenance/queries";
import { provenanceReadFailed, provenanceTenant } from "@/lib/platform/provenance/routes";
// SHIELD: activity provenance integrity — what an auditor needs to verify offline.
import { integrityBundle, parseSeqRange } from "@/lib/platform/provenance/verify";

export const dynamic = "force-dynamic";

// GET /api/provenance/export?format=csv|json&start&end&<filters>
// GET /api/provenance/export?format=csv|json&from&to  (by chain position, unfiltered)
//
// SHIELD: activity provenance as evidence. CSV has one row per record; JSON
// carries every record in full with the window's cost per outcome. Readable
// with a project API key (like the AI inventory export); recorded as data
// access either way. Credentials appear only as tokens. Every row carries its
// seq, record hash and chain hashes; the JSON also carries the checkpoints
// covering them and the public keys that signed those (`integrity`), which is
// what tools/provenance/verify-export.mjs checks offline.

const FORMATS = ["csv", "json"] as const;

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const format = (params.get("format") || "csv").toLowerCase();
	if (!(FORMATS as readonly string[]).includes(format)) return Response.json({ err: m.PROVENANCE_INVALID_FORMAT }, { status: 400 });
	const [seqErr, seqs] = parseSeqRange(params, MAX_EXPORT);
	if (seqErr) return Response.json({ err: seqErr }, { status: 400 });
	const [windowErr, window] = parseProvenanceWindow(params);
	if (windowErr || !window) return Response.json({ err: windowErr }, { status: 400 });
	const tenant = await provenanceTenant(request);
	if ("response" in tenant) return tenant.response;
	const filters = seqs ? {} : parseProvenanceFilters(params);
	try {
		const rows = seqs ? await exportProvenanceSeqRange(tenant.tenantId, seqs.from, seqs.to) : await exportProvenance(tenant.tenantId, window, filters);
		const day = new Date().toISOString().slice(0, 10);
		const headers = { "Cache-Control": "no-store", "Content-Disposition": `attachment; filename="shield360-activity-provenance_${day}.${format}"` };
		if (format === "json") {
			const cost = await costPerOutcome(tenant.tenantId, window);
			const integrity = await integrityBundle(tenant.tenantId, rows);
			const body = {
				generatedAt: new Date().toISOString(),
				window: cost.window,
				...(seqs ? { seqRange: { from: seqs.from.toString(), to: seqs.to.toString() } } : {}),
				filters,
				costPerOutcome: cost,
				integrity,
				records: rows,
			};
			return new Response(JSON.stringify(body, null, 2), { headers: { ...headers, "Content-Type": "application/json; charset=utf-8" } });
		}
		return new Response(provenanceCsv(rows, await integrityBundle(tenant.tenantId, rows)), { headers: { ...headers, "Content-Type": "text/csv; charset=utf-8" } });
	} catch (err) {
		return provenanceReadFailed(err);
	}
}

export const GET = withAccessLog("provenance.export", withRouteAccess("provenance.export", GETHandler, { requireDbConfig: true }));
