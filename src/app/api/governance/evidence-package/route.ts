import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { resolveActor, writeAuditEvent } from "@/lib/audit/record";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import {
	EvidenceLimitError,
	gatherEvidence,
	generateEvidencePackage,
	type EvidenceContext,
} from "@/lib/platform/governance/evidence-package/build";
import { parseEvidenceQuery } from "@/lib/platform/governance/evidence-package/query";
import { REPORT_PDF_PATH } from "@/lib/platform/governance/evidence-package/report-pdf";
import { evidenceSigner } from "@/lib/platform/governance/evidence-package/signing";
import { zipStream } from "@/lib/platform/governance/evidence-package/zip";
import { currentPrincipal } from "@/lib/rbac/permissions";
// SHIELD: compliance per app.
import { findApp } from "@/lib/platform/governance/app-compliance";
import { appScopeOf } from "@/lib/platform/governance/app-compliance/apps";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/governance/evidence-package?framework=&from=&to=
//
// An auditor-ready ZIP of the caller's own environment's evidence for one
// framework (ISO/IEC 42001 unless named) and a period of UTC days (at most
// 366, inside the history's retention): README, Statement of Applicability,
// control status and daily history, risk register, AI inventory summary,
// audit-log counts by action, policy settings, a report, and manifest.json
// listing every file's SHA-256 — signed with the evidence signing key when
// one is configured (signing.ts), and marked unsigned when not.
//
// Every package is recorded (id, environment, framework, period, manifest
// hash, key id, who, when) and its generation written to the audit log. The
// environment comes from the session, never from the query. The archive is
// streamed; reads that run too long or too large fail with a message.
//
// SHIELD: `&format=pdf` returns only the package's report.pdf. The package is
// built, signed and recorded exactly as for the ZIP (same permission, same
// Auditor rules, same limits), so the package id in the PDF's footer is a
// recorded package; the download is audited as evidence.report.download with
// the PDF's SHA-256 as listed in that package's manifest.
//
// SHIELD: compliance per app — `&asset=otel:<key>` builds the package for one
// app of the caller's environment (build.ts APP_SCOPED_FILES); the manifest
// names the app and lists which files are the app's and which hold the
// environment's evidence as a whole. An app the environment's inventory does
// not list is 404. The audit event carries the asset key.

async function contextOf(request: Request, tenantId: string): Promise<EvidenceContext> {
	const principal = await currentPrincipal(request);
	const prisma = (await import("@/lib/prisma")).default;
	const config = await prisma.databaseConfig.findUnique({
		where: { id: tenantId },
		select: { environment: true, projectId: true, project: { select: { name: true, organisationId: true, organisation: { select: { name: true } } } } },
	});
	// SHIELD: the generator's name for the report's prose (the manifest keeps the id). A lookup fault leaves it out.
	let user: { name: string | null; email: string | null } | null = null;
	try {
		if (principal?.userId) user = await prisma.user.findUnique({ where: { id: principal.userId }, select: { name: true, email: true } });
	} catch {
		user = null;
	}
	return {
		tenantId,
		organisationId: config?.project?.organisationId ?? principal?.organisationId ?? null,
		userId: principal?.userId ?? null,
		userName: (user?.name || user?.email || "").slice(0, 120) || null,
		environment: {
			projectId: config?.projectId ?? null,
			name: config?.environment ?? null,
			projectName: config?.project?.name ?? null,
			organisationName: config?.project?.organisation?.name ?? null,
		},
		// An Auditor's package carries their environment's audit counts only.
		auditor: !!principal?.auditor,
	};
}

type Format = "zip" | "pdf";

async function audit(request: Request, ctx: EvidenceContext, format: Format, outcome: "success" | "failed", metadata: Record<string, unknown>, targetId?: string) {
	try {
		const actor = await resolveActor(request);
		await writeAuditEvent(
			{
				category: "access",
				action: format === "pdf" ? "evidence.report.download" : "evidence.package.generate",
				outcome,
				targetType: "evidence_package",
				targetId,
				method: "GET",
				path: "/api/governance/evidence-package",
				status: outcome === "success" ? 200 : 500,
				metadata: { tenantId: ctx.tenantId, format, ...metadata },
			},
			{ ...actor, organisationId: actor.organisationId ?? ctx.organisationId ?? undefined, databaseConfigId: ctx.tenantId },
			request
		);
	} catch {
		// writeAuditEvent logs its own failures.
	}
}

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const format = params.get("format")?.trim() || "zip";
	if (format !== "zip" && format !== "pdf") return Response.json({ err: m.CONTROLS_INVALID_PARAM("format") }, { status: 400 });
	const [queryErr, query] = parseEvidenceQuery(params);
	if (queryErr || !query) return Response.json({ err: queryErr }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	const ctx = await contextOf(request, tenantId);
	// SHIELD: compliance per app — the app is the environment's own, found in its inventory.
	if (query.asset) {
		const app = await findApp(tenantId, query.asset).catch(() => null);
		if (!app) return Response.json({ err: m.APP_COMPLIANCE_NOT_FOUND }, { status: 404 });
		ctx.app = appScopeOf(app);
	}
	const scope = { framework: query.framework, from: query.from, to: query.to, ...(query.asset ? { asset: query.asset } : {}) };
	try {
		// SHIELD: in the demo organisation only, a repeat of today's request may reuse its recorded package.
		const { assembled, generatedAt, reused } = await generateEvidencePackage(ctx, query, evidenceSigner(), new Date(), gatherEvidence);
		const pdf = format === "pdf" ? assembled.entries.find((e) => e.path === REPORT_PDF_PATH) : undefined;
		const pdfSha256 = pdf ? assembled.manifest.files.find((f) => f.path === REPORT_PDF_PATH)?.sha256 : undefined;
		await audit(
			request,
			ctx,
			format,
			"success",
			{
				...scope,
				signed: !!assembled.keyId,
				keyId: assembled.keyId ?? undefined,
				manifestSha256: assembled.manifestSha256,
				files: assembled.manifest.files.length,
				...(reused ? { reused: true } : {}),
				...(pdfSha256 ? { reportSha256: pdfSha256 } : {}),
			},
			assembled.packageId
		);
		const headers = {
			"Cache-Control": "no-store",
			"X-Shield360-Evidence-Package": assembled.packageId,
			"X-Shield360-Evidence-Signed": assembled.keyId ? "true" : "false",
			...(assembled.keyId ? { "X-Shield360-Evidence-Key-Id": assembled.keyId } : {}),
			"X-Shield360-Evidence-Manifest-Sha256": assembled.manifestSha256,
		};
		if (pdf) {
			return new Response(Buffer.from(pdf.data), {
				headers: {
					...headers,
					"Content-Type": "application/pdf",
					"Content-Disposition": `attachment; filename="${assembled.fileName.replace(/\.zip$/, ".pdf")}"`,
					"X-Content-Type-Options": "nosniff",
					...(pdfSha256 ? { "X-Shield360-Evidence-Report-Sha256": pdfSha256 } : {}),
				},
			});
		}
		return new Response(zipStream(assembled.entries, generatedAt), {
			headers: {
				...headers,
				"Content-Type": "application/zip",
				"Content-Disposition": `attachment; filename="${assembled.fileName}"`,
			},
		});
	} catch (err) {
		await audit(request, ctx, format, "failed", { ...scope, reason: err instanceof EvidenceLimitError ? `limit_${err.status}` : "error" });
		if (err instanceof EvidenceLimitError) return Response.json({ err: err.message }, { status: err.status });
		consoleLog(`Evidence package failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.EVIDENCE_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("compliance.evidence.export", GETHandler, { requireDbConfig: true });
