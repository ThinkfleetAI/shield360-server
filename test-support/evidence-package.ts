import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { resolve } from "node:path";
import { inflateRawSync } from "node:zlib";
import type { GatheredEvidence } from "@/lib/platform/governance/evidence-package/build";
import type { ReportInput } from "@/lib/platform/governance/evidence-package/report";
import { buildControlsExport } from "@/lib/platform/governance/controls/evaluate";
import { heatMap, summariseRisks } from "@/lib/platform/governance/risk";
import { findingsForPeriod } from "@/lib/platform/governance/findings/period";
import { intakeForPeriod } from "@/lib/platform/governance/intake/period";
import { transportsForPeriod } from "@/lib/platform/governance/transports/evidence";
import { assessmentsForPeriod } from "@/lib/platform/governance/impact/report";
import { accountsEvidence } from "@/lib/platform/ai-accounts/evidence";
import { NOW, goodEvidence } from "./controls-evidence";
// SHIELD: dataset registry.
import { registerSummary } from "@/lib/platform/datasets/evidence";
import { sampleDataset } from "./datasets";

// SHIELD: evidence packages — fixtures for the package tests.

/** A fresh Ed25519 key pair as PEM, made for the test; never a real key. */
export function testEvidenceKey() {
	const { privateKey, publicKey } = generateKeyPairSync("ed25519");
	return {
		privatePem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
		publicPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
	};
}

/** Evidence as gatherEvidence returns it, built with the real builders over a good environment. */
export function fakeEvidence(): GatheredEvidence {
	const controls = buildControlsExport(goodEvidence(), "90d", "iso_42001", [], "cfg_a");
	return {
		controls: {
			...controls,
			history: {
				from: "2026-07-01",
				to: "2026-09-29",
				firstRecordedDay: null,
				presenceWindowDays: 7,
				breachWindowDays: 1,
				retentionDays: 1096,
				frameworks: [
					{ framework: "iso_42001", from: "2026-07-01", to: "2026-09-29", firstRecordedDay: null, presenceWindowDays: 7, breachWindowDays: 1, retentionDays: 1096, controls: [] },
				],
			},
		},
		soa: [],
		register: { generatedAt: NOW.toISOString(), summary: summariseRisks([], NOW), heatMap: heatMap([]), risks: [], owners: [], scoreThreshold: 12 },
		inventory: {
			generatedAt: NOW.toISOString(),
			lookbackDays: 90,
			policyEnabled: false,
			summary: { total: 0, active: 0, byType: {} as never, notApproved: 0, unreviewed: 0, highRisk: 0, unowned: 0, rejectedInUse: 0, decisionsExpired: 0 },
			assets: [],
			unavailable: [],
			vendors: [],
			owners: [],
		},
		scores: new Map(),
		audit: { organisationEvents: 3, environmentEvents: 2, actions: [{ action: "controls.soa.update", category: "change", outcome: "success", count: 3 }], environmentActions: [{ action: "controls.soa.update", count: 2 }] },
		policy: { enforcement: { settings: {}, view: {} as never }, dataRetention: { storesContent: false, settings: null } },
		// SHIELD: findings and corrective actions: none raised.
		findings: findingsForPeriod([], "2026-07-01", "2026-09-29"),
		// SHIELD: internal audits and management reviews: none in the period.
		internalAudits: [],
		managementReviews: [],
		// SHIELD: AI requests: none submitted.
		intake: intakeForPeriod([], "2026-07-01", "2026-09-29"),
		// SHIELD: transports: none in the period.
		transports: transportsForPeriod([], "cfg_test_tenant", "2026-07-01", "2026-09-29T23:59:59.999Z"),
		// SHIELD: impact assessments: none, and nothing in scope.
		impactAssessments: assessmentsForPeriod([], "2026-07-01", "2026-09-29", { inScope: 0, assessed: 0, missing: 0, overdue: 0, inReview: 0, drafts: 0 }),
		// SHIELD: AI account identity: one personal account (masked) and one company account.
		aiAccounts: accountsEvidence([
			{ id: "a1", userName: "jo.example", hostName: "JO-MBP", tool: "claude-code", authMode: "account", planTier: "claude_max", vendorOrgId: "", vendorOrgName: "", kind: "personal", reason: "personal_plan", identifierKind: "email", identifier: "j•••@personal-mail.example", revealable: false, identifierStored: "masked", accountRef: "abcd1234", firstSeenAt: "2026-08-01T00:00:00.000Z", lastSeenAt: "2026-09-20T00:00:00.000Z", listSpend: 12, responses: 40 },
			{ id: "a2", userName: "sam.example", hostName: "SAM-WIN", tool: "codex", authMode: "account", planTier: "business", vendorOrgId: "ws-1", vendorOrgName: "Example Co", kind: "company", reason: "approved_org", identifierKind: "email", identifier: "sam@company.example", revealable: false, identifierStored: "full", accountRef: "ef567890", firstSeenAt: "2026-08-01T00:00:00.000Z", lastSeenAt: "2026-09-20T00:00:00.000Z", listSpend: 0, responses: 0 },
		]),
		// SHIELD: data lineage: counts by classification and outcome only.
		dataLineage: {
			flows: 3,
			events: 42,
			sources: 2,
			consumers: 2,
			destinations: 2,
			sensitiveFlows: 2,
			outcomes: { allowed: 30, warned: 2, masked: 6, blocked: 4, error: 0 },
			byOrigin: { data_gateway: 1, mcp_gateway: 1, guard: 1, traces: 0 },
			classifications: [
				{ key: "pii", family: "class", flows: 2, events: 20, sensitivity: "restricted", owned: true },
				{ key: "email", family: "kind", flows: 1, events: 6, sensitivity: "restricted", owned: false },
			],
			unowned: ["email"],
			unavailable: [],
		},
		// SHIELD: dataset registry — one governed dataset and one proposed with gaps; free text carries markers.
		datasets: registerSummary([sampleDataset(), sampleDataset({ id: "ds_2", name: "Eval set", purpose: "evaluation", usage: "evaluates", status: "proposed", ownerUserId: null, license: "" })]),
	} as unknown as GatheredEvidence;
}

/** Reads a ZIP back into its files, through its central directory. Stored and deflated entries only. */
export function unzip(archive: Buffer): Map<string, Buffer> {
	const files = new Map<string, Buffer>();
	const end = archive.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
	if (end < 0) throw new Error("no end of central directory");
	const count = archive.readUInt16LE(end + 10);
	let at = archive.readUInt32LE(end + 16);
	for (let i = 0; i < count; i++) {
		if (archive.readUInt32LE(at) !== 0x02014b50) throw new Error("bad central header");
		const method = archive.readUInt16LE(at + 10);
		const compressedSize = archive.readUInt32LE(at + 20);
		const nameLength = archive.readUInt16LE(at + 28);
		const extraLength = archive.readUInt16LE(at + 30);
		const commentLength = archive.readUInt16LE(at + 32);
		const offset = archive.readUInt32LE(at + 42);
		const name = archive.subarray(at + 46, at + 46 + nameLength).toString("utf8");
		const localNameLength = archive.readUInt16LE(offset + 26);
		const localExtraLength = archive.readUInt16LE(offset + 28);
		const start = offset + 30 + localNameLength + localExtraLength;
		const body = archive.subarray(start, start + compressedSize);
		files.set(name, method === 8 ? inflateRawSync(body) : Buffer.from(body));
		at += 46 + nameLength + extraLength + commentLength;
	}
	return files;
}

const READ_PDF = `
import { readFileSync } from "node:fs";
import { extractText, getDocumentProxy, getMeta } from "unpdf";
const pdf = await getDocumentProxy(new Uint8Array(readFileSync(0)));
const { text } = await extractText(pdf, { mergePages: false });
const { info } = await getMeta(pdf);
process.stdout.write(JSON.stringify({ pages: text, info }));
`;

/**
 * A PDF read back with unpdf, page by page. Run in a child Node process:
 * unpdf loads PDF.js with a dynamic import, which Jest's module VM refuses.
 * Throws when PDF.js cannot parse the bytes.
 */
export function readPdf(bytes: Uint8Array): { pages: string[]; info: Record<string, unknown> } {
	const out = execFileSync(process.execPath, ["--input-type=module", "-e", READ_PDF], {
		input: Buffer.from(bytes),
		cwd: resolve(__dirname, ".."),
		maxBuffer: 64 * 1024 * 1024,
		stdio: ["pipe", "pipe", "pipe"],
	});
	return JSON.parse(out.toString("utf8"));
}

/** Text with every run of whitespace made one space, for matching across wrapped lines. */
export const squash = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * The report's input with something in every section, including text a
 * renderer must not trust (markup, PDF operators, characters outside the
 * report font). Ask for more risks or findings to make a long table.
 */
export function sampleReportInput(options: { risks?: number; findings?: number; signed?: boolean } = {}): ReportInput {
	const evidence = fakeEvidence();
	const controls = evidence.controls.frameworks.find((f) => f.id === "iso_42001")!;
	const statuses = ["met", "gap", "no_evidence", "not_applicable"] as const;
	const rows = controls.controls.map((c, i) => ({ ...c, status: statuses[i % statuses.length] }));
	const levels = ["critical", "high", "medium", "low"];
	const signed = options.signed ?? true;
	const risks = options.risks ?? 3;
	const findings = options.findings ?? 2;
	return {
		packageId: "evp_sample0001",
		generatedAt: "2026-10-10T12:00:00.000Z",
		generatedByUserId: "user_a",
		environment: { databaseConfigId: "cfg_a", name: "production", projectName: "Payments", organisationName: "Acme Ltd" },
		framework: { id: "iso_42001", name: "ISO/IEC 42001", version: "2023" },
		period: { from: "2026-07-01", to: "2026-09-29" },
		signed,
		keyId: signed ? "2026-10" : null,
		disclaimer: evidence.controls.disclaimer,
		controls: { ...controls, controls: rows },
		soa: rows.map((c, i) => ({
			framework: "iso_42001",
			controlId: c.controlId,
			applicability: i % 5 === 4 ? "not_applicable" : "applicable",
			justification: "",
			owner: "",
			evidenceRef: "",
			reviewCadenceDays: 365,
			lastReviewedAt: null,
			reviewedBy: "",
			reviewDueAt: null,
			updatedAt: null,
		})),
		history: {
			framework: "iso_42001",
			from: "2026-07-01",
			to: "2026-09-29",
			firstRecordedDay: "2026-07-01",
			presenceWindowDays: 7,
			breachWindowDays: 1,
			retentionDays: 1096,
			controls: rows.map((c, i) => ({
				controlId: c.controlId,
				days: [],
				summary: { days: 91, recorded: 91 - i, notRecorded: i, met: 80 - i, gap: 11, noEvidence: 0, notApplicable: 0, metPercent: Math.floor(((80 - i) / 91) * 100), firstGap: null, lastGap: null },
			})),
		},
		risks: {
			total: risks,
			open: 2,
			highOrCritical: 1,
			unowned: 1,
			rows: Array.from({ length: risks }, (_, i) => ({
				title:
					i === 0
						? `Prompt injection via "tool" output <img src=x onerror=alert(1)> ) Tj /JavaScript (app.alert(1)) BT ET`
						: i === 1
							? `Zoë's Łódź café — naïve façade “quoted” ✓ 中文 עברית 🚀 \u0000\u0007\uD800 ${"long text ".repeat(60)}`
							: `Risk ${i + 1}: model output used without review`,
				level: levels[i % levels.length],
				status: i % 3 === 0 ? "treating" : "open",
				owner: i % 4 === 0 ? "" : "Head of AI",
				score: 25 - (i % 20),
			})),
		},
		findings: {
			summary: { opened: 2, closed: 1, openAtEnd: 1, acceptedAtEnd: 0, overdueAtEnd: 1 },
			rows: Array.from({ length: findings }, (_, i) => ({
				id: `f${i + 1}`,
				title: i === 0 ? "Unapproved model in use by support" : `Finding ${i + 1}`,
				severity: i === 0 ? "high" : "low",
				status: i === 0 ? "contained" : "closed",
				owner: "=cmd|' /C calc'!A0",
				dueDate: "2026-08-01",
				controls: "A.6.2.6, A.9.3",
				opened: "2026-07-02",
				closed: i === 0 ? "" : "2026-09-01",
				overdue: i === 0,
			})),
		},
		internalAudits: [
			{ id: "a1", title: "Q3 internal audit", framework: "iso_42001", plannedDate: "2026-08-15", status: "reported", reportedAt: "2026-08-20", controls: 12, conclusions: { conforms: 9, minor_nc: 2, major_nc: 0, observation: 1 } },
		],
		managementReviews: [
			{
				id: "r1",
				title: "2026 management review",
				meetingDate: "2026-09-15",
				period: "2025-09-01 – 2026-08-31",
				status: "signed_off",
				attendees: 3,
				actions: { total: 2, open: 1, done: 1, cancelled: 0, overdue: 0 },
				signedOffAt: "2026-09-16",
			},
		],
		// SHIELD: AI requests, with text a person typed that must be escaped.
		intake: {
			summary: { submitted: 2, approved: 1, rejected: 1, withdrawn: 0, openAtEnd: 0, overdueAtEnd: 0 },
			rows: [
				{ id: "i1", name: "<script>alert(1)</script> Cursor", type: "tool", status: "approved", riskRating: "medium", submitted: "2026-07-03", decided: "2026-07-05", expires: "2026-10-01", effects: "Inventory: approved with conditions until the expiry", overdue: false },
				{ id: "i2", name: "v0", type: "tool", status: "rejected", riskRating: "", submitted: "2026-08-03", decided: "2026-08-04", expires: "", effects: "Inventory: recorded as rejected", overdue: false },
			],
		},
		inventory: { total: 14, active: 9, notApproved: 2, unowned: 1, highRisk: 1 },
		audit: {
			organisationEvents: 40,
			environmentEvents: 12,
			actions: [
				{ action: "controls.soa.update", count: 7 },
				{ action: "evidence.package.generate", count: 5 },
			],
		},
		files: ["README.txt", "control-status.csv", "manifest.json", "report.html", "report.pdf"],
	};
}
