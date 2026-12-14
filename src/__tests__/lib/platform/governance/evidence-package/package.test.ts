/**
 * @jest-environment node
 *
 * SHIELD: evidence packages — the manifest lists and hashes every file; the
 * Ed25519 signature round-trips and survives a key rotation; an unsigned
 * package says so in its manifest, README and report; a changed file or
 * manifest is caught; the ZIP opens with an ordinary reader; the period is
 * validated (at most 366 days, within the history kept, ending yesterday);
 * and verification answers known, unknown and changed packages.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { assemblePackage, auditCounts, type AssembledPackage, EVIDENCE_LIMITS, EvidenceLimitError, type EvidenceContext } from "@/lib/platform/governance/evidence-package/build";
import { checkFiles, parseManifest, serialiseManifest, sha256Hex, UNLISTED } from "@/lib/platform/governance/evidence-package/manifest";
import { daysInPeriod, parseEvidenceQuery, statusPeriodFor } from "@/lib/platform/governance/evidence-package/query";
import { checkManifestSignature, evidenceSigner, publishedEvidenceKeys } from "@/lib/platform/governance/evidence-package/signing";
import { MAX_VERIFY_BODY_BYTES, parseVerifyBody, readBodyCapped, signatureBytes, verifyEvidence } from "@/lib/platform/governance/evidence-package/verify";
import { crc32, zipBuffer } from "@/lib/platform/governance/evidence-package/zip";
import getMessage from "@/constants/messages";
import { findingsForPeriod } from "@/lib/platform/governance/findings/period";
import { intakeForPeriod } from "@/lib/platform/governance/intake/period";
import { fakeEvidence, readPdf, squash, testEvidenceKey, unzip } from "../../../../../../test-support/evidence-package";
// SHIELD: NIST AI RMF package.
import { buildControlsExport } from "@/lib/platform/governance/controls/evaluate";
import { goodEvidence } from "../../../../../../test-support/controls-evidence";

const NOW = new Date("2026-10-10T12:00:00.000Z");
const ctx: EvidenceContext = {
	tenantId: "cfg_a",
	organisationId: "org_a",
	userId: "user_a",
	environment: { projectId: "proj_a", name: "production", projectName: "Payments" },
};
const query = { framework: "iso_42001" as const, from: "2026-07-01", to: "2026-09-29" };
const bytes = (s: string) => new Uint8Array(Buffer.from(s, "utf8"));

const current = testEvidenceKey();
const retired = testEvidenceKey();
const signingEnv = { SHIELD360_EVIDENCE_SIGNING_KEY: current.privatePem, SHIELD360_EVIDENCE_SIGNING_KEY_ID: "2026-10" };

function build(env: Record<string, string | undefined> = signingEnv) {
	return assemblePackage(ctx, query, fakeEvidence(), evidenceSigner(env), NOW, "evp_test0001");
}

describe("manifest", () => {
	it("lists every file but its own with its SHA-256 and size, and what the package covers", async () => {
		const pkg = await build();
		const files = unzip(zipBuffer(pkg.entries, NOW));
		const listed = pkg.manifest.files.map((f) => f.path);
		expect(listed).toEqual([...listed].sort());
		for (const path of [
			"README.txt",
			"SHA256SUMS",
			"ai-inventory-summary.json",
			"ai-inventory.csv",
			"audit-log-summary.json",
			"control-history.json",
			"control-status.csv",
			"control-status.json",
			// SHIELD: AI requests and approvals.
			"ai-requests.csv",
			"ai-requests.json",
			// SHIELD: findings and corrective actions.
			"findings.csv",
			"findings.json",
			"policy-settings.json",
			"report.html",
			// SHIELD: the report as a PDF.
			"report.pdf",
			"risk-register.csv",
			"risk-register.json",
			"statement-of-applicability.json",
			// SHIELD: transports between environments.
			"transports.csv",
			"transports.json",
		]) {
			const entry = pkg.manifest.files.find((f) => f.path === path)!;
			expect(entry).toBeTruthy();
			expect(entry.sha256).toBe(sha256Hex(files.get(path)!));
			expect(entry.bytes).toBe(files.get(path)!.length);
		}
		for (const path of UNLISTED) expect(listed).not.toContain(path);
		expect(pkg.manifest).toEqual(
			expect.objectContaining({
				packageId: "evp_test0001",
				generatedAt: NOW.toISOString(),
				generatedBy: { userId: "user_a" },
				environment: { databaseConfigId: "cfg_a", projectId: "proj_a", name: "production" },
				framework: expect.objectContaining({ id: "iso_42001" }),
				period: { from: "2026-07-01", to: "2026-09-29" },
				signature: { signed: true, algorithm: "Ed25519", keyId: "2026-10" },
			})
		);
		// The archive's manifest is byte for byte the one that was hashed and signed.
		expect(files.get("manifest.json")!.toString("utf8")).toBe(pkg.manifestText);
		expect(sha256Hex(files.get("manifest.json")!)).toBe(pkg.manifestSha256);
		expect(serialiseManifest(parseManifest(pkg.manifestText)!)).toBe(pkg.manifestText);
	});

	it("names the person who generated it by user id only, and states it is not a certification", async () => {
		const pkg = await build();
		const files = unzip(zipBuffer(pkg.entries, NOW));
		expect(JSON.stringify(pkg.manifest.generatedBy)).toBe('{"userId":"user_a"}');
		// SHIELD: the report's prose never shows the raw user or environment id.
		expect(files.get("report.html")!.toString()).not.toMatch(/user_a|\(cfg_a\)/);
		expect(pkg.manifest.disclaimer).toBe(getMessage().EVIDENCE_NOT_CERTIFICATION);
		expect(files.get("README.txt")!.toString()).toContain(getMessage().EVIDENCE_NOT_CERTIFICATION);
		expect(files.get("report.html")!.toString()).toContain(getMessage().EVIDENCE_NOT_CERTIFICATION_TITLE);
	});

	it("keeps audit-log counts by action, never record contents", async () => {
		const files = unzip(zipBuffer((await build()).entries, NOW));
		const summary = JSON.parse(files.get("audit-log-summary.json")!.toString());
		expect(summary.environment).toEqual({ events: 2, byAction: [{ action: "controls.soa.update", count: 2 }] });
		expect(JSON.stringify(summary)).not.toMatch(/actorEmail|"ip"|metadata/);
	});

	it("SHA256SUMS agrees with the manifest", async () => {
		const pkg = await build();
		const files = unzip(zipBuffer(pkg.entries, NOW));
		const sums = files.get("SHA256SUMS")!.toString().trim().split("\n");
		for (const line of sums) {
			const [hash, path] = line.split(/\s+/);
			expect(pkg.manifest.files.find((f) => f.path === path)?.sha256).toBe(hash);
		}
	});
});

describe("SHIELD: EU AI Act statement", () => {
	it("carries every Article's status, the roles and the source as eu-ai-act-statement.json, listed and hashed in the manifest", async () => {
		const { buildStatement } = await import("@/lib/platform/governance/eu-ai-act/statement");
		const { evaluateFramework } = await import("@/lib/platform/governance/controls/evaluate");
		const { euAiActPack } = await import("@/lib/platform/governance/policy-packs/eu-ai-act");
		const { goodEvidence, goodEuEvidence } = await import("../../../../../../test-support/controls-evidence");
		const statement = buildStatement(evaluateFramework(euAiActPack, goodEvidence()), goodEuEvidence().profile, NOW.toISOString(), "Evidence, not legal advice.");
		const evidence = { ...fakeEvidence(), euAiAct: { ...statement, incidents: [], literacy: goodEuEvidence().literacy } };
		const pkg = await assemblePackage(ctx, { ...query, framework: "eu_ai_act" }, evidence, evidenceSigner(signingEnv), NOW, "evp_test0002");
		const files = unzip(zipBuffer(pkg.entries, NOW));
		const body = JSON.parse(files.get("eu-ai-act-statement.json")!.toString());
		expect(body.obligations).toHaveLength(33);
		expect(body.source.url).toBe("https://eur-lex.europa.eu/eli/reg/2024/1689/oj");
		expect(pkg.manifest.files.find((f) => f.path === "eu-ai-act-statement.json")?.sha256).toBe(sha256Hex(files.get("eu-ai-act-statement.json")!));
		// Another framework's package has none.
		expect(unzip(zipBuffer((await build()).entries, NOW)).has("eu-ai-act-statement.json")).toBe(false);
	});
});

describe("signature", () => {
	it("round-trips: the signature in the package verifies under the published key", async () => {
		const pkg = await build();
		const files = unzip(zipBuffer(pkg.entries, NOW));
		const keys = publishedEvidenceKeys(signingEnv);
		expect(keys).toEqual([expect.objectContaining({ kid: "2026-10", algorithm: "Ed25519", current: true })]);
		expect(files.get("manifest.sig")!.length).toBe(64);
		expect(checkManifestSignature(files.get("manifest.json")!, "2026-10", files.get("manifest.sig")!, keys)).toBe("valid");
		const info = JSON.parse(files.get("signature.json")!.toString());
		expect(info).toEqual(expect.objectContaining({ algorithm: "Ed25519", keyId: "2026-10", manifestSha256: pkg.manifestSha256 }));
		expect(Buffer.from(info.signature, "base64").equals(files.get("manifest.sig")!)).toBe(true);
		expect(files.get("public-key.pem")!.toString()).toBe(keys[0].publicKey);
		// Never the private key.
		for (const [, data] of Array.from(files)) expect(data.toString()).not.toContain("PRIVATE KEY");
	});

	it("still verifies a package signed with a retired key after rotation", async () => {
		const oldEnv = { SHIELD360_EVIDENCE_SIGNING_KEY: retired.privatePem, SHIELD360_EVIDENCE_SIGNING_KEY_ID: "2026-09" };
		const old = await build(oldEnv);
		const rotated = { ...signingEnv, SHIELD360_EVIDENCE_PUBLIC_KEYS: JSON.stringify([{ kid: "2026-09", publicKey: retired.publicPem }]) };
		const keys = publishedEvidenceKeys(rotated);
		expect(keys.map((k) => [k.kid, k.current])).toEqual([
			["2026-10", true],
			["2026-09", false],
		]);
		expect(checkManifestSignature(bytes(old.manifestText), "2026-09", old.signature, keys)).toBe("valid");
		// Under the new key alone it does not.
		expect(checkManifestSignature(bytes(old.manifestText), "2026-10", old.signature, keys)).toBe("invalid");
		// And without the retired key published, its id is unknown.
		expect(checkManifestSignature(bytes(old.manifestText), "2026-09", old.signature, publishedEvidenceKeys(signingEnv))).toBe("unknown_key");
	});

	it("catches a changed manifest and a changed file", async () => {
		const pkg = await build();
		const keys = publishedEvidenceKeys(signingEnv);
		const tampered = pkg.manifestText.replace('"to": "2026-09-29"', '"to": "2026-09-30"');
		expect(tampered).not.toBe(pkg.manifestText);
		expect(checkManifestSignature(bytes(tampered), "2026-10", pkg.signature, keys)).toBe("invalid");

		const files = Array.from(unzip(zipBuffer(pkg.entries, NOW))).map(([path, data]) => ({ path, data: new Uint8Array(data) }));
		expect(checkFiles(pkg.manifest, files).every((c) => c.status === "ok")).toBe(true);
		const changed = files.map((f) => (f.path === "risk-register.json" ? { ...f, data: bytes('{"risks":[]}\n') } : f));
		expect(checkFiles(pkg.manifest, changed)).toContainEqual({ path: "risk-register.json", status: "changed" });
		const missing = files.filter((f) => f.path !== "control-history.json");
		expect(checkFiles(pkg.manifest, missing)).toContainEqual({ path: "control-history.json", status: "missing" });
		const added = [...files, { path: "extra.json", data: bytes("{}") }];
		expect(checkFiles(pkg.manifest, added)).toContainEqual({ path: "extra.json", status: "unlisted" });
	});

	it("refuses keys that are not Ed25519, ids that are not ids, and unreadable keys, without logging them", () => {
		const { consoleLog } = jest.requireMock("@/utils/log") as { consoleLog: jest.Mock };
		consoleLog.mockClear();
		expect(evidenceSigner({ SHIELD360_EVIDENCE_SIGNING_KEY: current.privatePem, SHIELD360_EVIDENCE_SIGNING_KEY_ID: "bad id!" })).toBeNull();
		expect(evidenceSigner({ SHIELD360_EVIDENCE_SIGNING_KEY: "not a key", SHIELD360_EVIDENCE_SIGNING_KEY_ID: "2026-10" })).toBeNull();
		for (const [message] of consoleLog.mock.calls) {
			expect(String(message)).not.toContain("not a key");
			expect(String(message)).not.toContain("PRIVATE KEY");
		}
		// The PEM may also be given base64-encoded onto one line.
		const oneLine = Buffer.from(current.privatePem).toString("base64");
		expect(evidenceSigner({ SHIELD360_EVIDENCE_SIGNING_KEY: oneLine, SHIELD360_EVIDENCE_SIGNING_KEY_ID: "2026-10" })?.keyId).toBe("2026-10");
	});
});

describe("report.pdf", () => {
	it("is in the package, hashed in the manifest and covered by its signature", async () => {
		const pkg = await build();
		const files = unzip(zipBuffer(pkg.entries, NOW));
		const pdf = files.get("report.pdf")!;
		expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
		expect(pkg.manifest.files.find((f) => f.path === "report.pdf")).toEqual({ path: "report.pdf", sha256: sha256Hex(pdf), bytes: pdf.length });
		expect(files.get("SHA256SUMS")!.toString()).toContain(`${sha256Hex(pdf)}  report.pdf`);
		expect(checkManifestSignature(files.get("manifest.json")!, "2026-10", files.get("manifest.sig")!, publishedEvidenceKeys(signingEnv))).toBe("valid");
		const all = Array.from(files).map(([path, data]) => ({ path, data: new Uint8Array(data) }));
		expect(checkFiles(pkg.manifest, all).every((c) => c.status === "ok")).toBe(true);
		// A changed PDF is caught like any other file.
		const changed = all.map((f) => (f.path === "report.pdf" ? { ...f, data: new Uint8Array(Buffer.concat([Buffer.from(f.data), Buffer.from(" ")])) } : f));
		expect(checkFiles(pkg.manifest, changed).find((c) => c.path === "report.pdf")!.status).toBe("changed");
		expect(files.get("README.txt")!.toString()).toContain("report.pdf");
	});

	it("says what report.html says, for the same package", async () => {
		const m = getMessage();
		const pkg = await build();
		const files = unzip(zipBuffer(pkg.entries, NOW));
		const { pages } = readPdf(files.get("report.pdf")!);
		const text = squash(pages.join("\n"));
		for (const expected of ["evp_test0001", m.EVIDENCE_REPORT_SIGNED("2026-10"), "Payments / production", m.EVIDENCE_NOT_CERTIFICATION, m.EVIDENCE_REPORT_FINDINGS_SUMMARY(0, 0, 0, 0, 0)]) {
			expect(text).toContain(squash(expected));
			expect(files.get("report.html")!.toString()).toContain(expected.replace(/'/g, "&#39;"));
		}
		for (const file of pkg.manifest.files) expect(text).toContain(file.path);
	});
});

describe("unsigned", () => {
	it("still produces the package with hashes, and says it is unsigned in the manifest, README and report", async () => {
		const pkg = await build({});
		const files = unzip(zipBuffer(pkg.entries, NOW));
		expect(pkg.signature).toBeNull();
		expect(pkg.keyId).toBeNull();
		expect(pkg.manifest.signature).toEqual({ signed: false, algorithm: null, keyId: null });
		expect(files.has("manifest.sig")).toBe(false);
		expect(files.has("signature.json")).toBe(false);
		expect(files.get("README.txt")!.toString()).toContain(getMessage().EVIDENCE_REPORT_UNSIGNED);
		expect(files.get("report.html")!.toString()).toContain("Unsigned");
		expect(squash(readPdf(files.get("report.pdf")!).pages[0])).toContain(squash(getMessage().EVIDENCE_REPORT_UNSIGNED));
		expect(pkg.manifest.files.length).toBeGreaterThan(10);
		expect(publishedEvidenceKeys({})).toEqual([]);
		expect(checkManifestSignature(bytes(pkg.manifestText), null, null, [])).toBe("unsigned");
	});
});

describe("what the package leaves out", () => {
	const asset = {
		key: "vendor:openai",
		type: "vendor",
		name: "OpenAI",
		vendor: "openai",
		active: true,
		firstSeen: null,
		lastSeen: null,
		usage: { responses: 1, tokens: 2, seconds: 3, samples: 0, requests: 4, calls: 5 },
		people: ["alice@corp.example"],
		machines: ["alice-macbook"],
		reportedUsers: 0,
		evidence: [
			{ source: "connector", name: "openai-billing", count: 1234.56, unit: "amount", first: null, last: null },
			{ source: "gateway", name: "chat", count: 7, unit: "calls", first: null, last: null },
		],
		approval: "approved",
		approvalReason: "inside",
		outside: [],
		status: "approved",
		decisionExpired: false,
		record: null,
		findings: {},
		related: [],
	};

	it("keeps spend and names out of the AI inventory files, for whoever generates it", async () => {
		const evidence = fakeEvidence();
		(evidence.inventory as { assets: unknown[] }).assets = [asset];
		const files = unzip(zipBuffer((await assemblePackage(ctx, query, evidence, null, NOW)).entries, NOW));
		const csv = files.get("ai-inventory.csv")!.toString();
		expect(csv).not.toContain("1234.56");
		expect(csv).not.toContain("amount");
		expect(csv).toContain("gateway:chat 7 calls");
		const summary = files.get("ai-inventory-summary.json")!.toString();
		for (const text of [csv, summary]) {
			expect(text).not.toContain("alice@corp.example");
			expect(text).not.toContain("alice-macbook");
		}
		expect(JSON.parse(summary).assets[0]).toEqual(expect.objectContaining({ peopleCount: 1, machineCount: 1 }));
	});

	it("an Auditor's package has no organization-wide audit counts", async () => {
		const evidence = fakeEvidence();
		evidence.audit = { organisationEvents: null, environmentEvents: 2, actions: null, environmentActions: [{ action: "controls.soa.update", count: 2 }] };
		const files = unzip(zipBuffer((await assemblePackage({ ...ctx, auditor: true }, query, evidence, null, NOW)).entries, NOW));
		const summary = JSON.parse(files.get("audit-log-summary.json")!.toString());
		expect(summary.organisation).toBeNull();
		expect(summary.environment.events).toBe(2);
		expect(files.get("report.html")!.toString()).toContain(getMessage().EVIDENCE_REPORT_AUDIT_SUMMARY_ENVIRONMENT(2));
	});

	it("never asks for the organization's audit counts for an Auditor", async () => {
		const prisma = (jest.requireMock("@/lib/prisma") as { default: Record<string, any> }).default;
		prisma.auditEvent = { groupBy: jest.fn(async () => [{ action: "x", _count: { _all: 1 } }]) };
		const counts = await auditCounts("org_a", "cfg_a", query, true);
		expect(prisma.auditEvent.groupBy).toHaveBeenCalledTimes(1);
		expect(prisma.auditEvent.groupBy.mock.calls[0][0].where).toEqual(expect.objectContaining({ organisationId: "org_a", AND: expect.any(Array) }));
		expect(counts).toEqual(expect.objectContaining({ organisationEvents: null, actions: null, environmentEvents: 1 }));
		prisma.auditEvent.groupBy.mockClear();
		await auditCounts("org_a", "cfg_a", query, false);
		expect(prisma.auditEvent.groupBy).toHaveBeenCalledTimes(2);
	});
});

describe("the public verify body", () => {
	const streamed = (bytes: number) =>
		new Request("http://localhost/api/evidence/verify", {
			method: "POST",
			// Chunked: no content-length to go by.
			body: new ReadableStream({
				start(controller) {
					for (let sent = 0; sent < bytes; sent += 64 * 1024) controller.enqueue(new Uint8Array(Math.min(64 * 1024, bytes - sent)));
					controller.close();
				},
			}),
			duplex: "half",
		} as RequestInit);

	it("is read no further than 2 MB, whatever the request declares", async () => {
		expect(streamed(1024).headers.get("content-length")).toBeNull();
		expect(await readBodyCapped(streamed(1024))).toHaveLength(1024);
		expect(await readBodyCapped(streamed(MAX_VERIFY_BODY_BYTES + 1))).toBeNull();
	});
});

// SHIELD: findings and corrective actions over the period.
describe("findings", () => {
	const finding = (id: string, created: string, steps: [string, string][], patch: Record<string, unknown> = {}) => ({
		id,
		source: "control_gap",
		framework: "iso_42001",
		controlIds: ["A.6.2.7"],
		riskId: null,
		title: `Finding ${id}`,
		description: "",
		severity: "high",
		owner: "Platform team",
		dueDate: "2026-08-01",
		status: steps[steps.length - 1][1],
		containment: "Paused the agent",
		rootCause: "",
		actionPlan: "",
		actionDoneAt: null,
		effectivenessReviewAt: null,
		effectivenessBasis: null,
		effectivenessReason: "",
		acceptanceJustification: "",
		acceptanceApprover: "",
		suggestionKey: null,
		createdByUserId: "user_a",
		createdAt: created,
		updatedAt: created,
		closedAt: null,
		overdue: false,
		reviewDue: false,
		events: steps.map(([at, toStatus], i) => ({ id: `${id}${i}`, action: i ? "contain" : "create", fromStatus: null, toStatus, changed: [], basis: null, actorUserId: "user_a", at })),
		...patch,
	});

	function withFindings() {
		const evidence = fakeEvidence();
		const rows = [
			finding("f1", "2026-07-02T00:00:00.000Z", [["2026-07-02T00:00:00.000Z", "open"], ["2026-07-03T00:00:00.000Z", "contained"]], {
				title: `<script>alert(1)</script> & "quotes"`,
				owner: "=cmd|' /C calc'!A0",
			}),
			finding("f2", "2026-07-05T00:00:00.000Z", [["2026-07-05T00:00:00.000Z", "open"], ["2026-09-01T00:00:00.000Z", "closed"]], { closedAt: "2026-09-01T00:00:00.000Z" }),
		];
		(evidence as unknown as { findings: unknown }).findings = findingsForPeriod(rows as never, query.from, query.to);
		return evidence;
	}

	it("carries the period's findings as JSON and CSV, with counts as at the end of the period", async () => {
		const files = unzip(zipBuffer((await assemblePackage(ctx, query, withFindings(), null, NOW, "evp_f")).entries, NOW));
		const json = JSON.parse(files.get("findings.json")!.toString());
		expect(json.period).toEqual({ from: query.from, to: query.to });
		expect(json.summary).toEqual({ opened: 2, closed: 1, openAtEnd: 1, acceptedAtEnd: 0, overdueAtEnd: 1 });
		expect(json.findings.map((f: { id: string; statusAtEnd: string }) => [f.id, f.statusAtEnd])).toEqual([
			["f1", "contained"],
			["f2", "closed"],
		]);
		const csv = files.get("findings.csv")!.toString();
		expect(csv).toContain("'=cmd|' /C calc'!A0");
		expect(csv).not.toMatch(/,=cmd/);
	});

	it("adds a findings section to report.html, escaped", async () => {
		const m = getMessage();
		const html = unzip(zipBuffer((await assemblePackage(ctx, query, withFindings(), null, NOW, "evp_f")).entries, NOW)).get("report.html")!.toString();
		expect(html).toContain(m.EVIDENCE_REPORT_FINDINGS);
		expect(html).toContain(m.EVIDENCE_REPORT_FINDINGS_SUMMARY(2, 1, 1, 1, 0));
		expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quotes&quot;");
		expect(html).not.toContain("<script>");
		expect(html).toContain(`${m.FINDING_STATUS_LABELS.contained} (${m.EVIDENCE_REPORT_FINDING_OVERDUE})`);
	});

	it("says there were none when no finding falls in the period", async () => {
		const html = unzip(zipBuffer((await build()).entries, NOW)).get("report.html")!.toString();
		expect(html).toContain(getMessage().EVIDENCE_REPORT_FINDINGS_SUMMARY(0, 0, 0, 0, 0));
	});
});

// SHIELD: AI requests and their decisions over the period.
describe("AI requests", () => {
	const request = (id: string, created: string, steps: [string, string, string][], patch: Record<string, unknown> = {}) => ({
		id,
		requesterUserId: "user_req",
		assetType: "model",
		assetKey: "model:claude-sonnet-4",
		name: `Request ${id}`,
		vendor: "anthropic",
		purpose: "Summaries",
		useCase: "",
		dataCategories: ["email"],
		users: "Support",
		justification: "Faster replies",
		requestedDays: 90,
		status: steps[steps.length - 1][2],
		infoQuestion: "",
		infoAnswer: "",
		riskRating: "medium",
		owner: "Support lead",
		conditions: "",
		decisionExpiresAt: "2026-12-31T23:59:59.999Z",
		rejectionReason: "",
		reviewerUserId: "user_rev",
		decidedAt: steps.length > 1 ? steps[steps.length - 1][0] : null,
		effects: [
			{ kind: "inventory", outcome: "applied", code: "approved_by_exception" },
			{ kind: "approved_models", outcome: "applied", code: "model_added" },
		],
		riskId: null,
		createdAt: created,
		updatedAt: created,
		expired: false,
		reviewOverdue: false,
		events: steps.map(([at, action, toStatus], i) => ({ id: `${id}${i}`, action, fromStatus: null, toStatus, changed: [], actorUserId: "user_rev", at })),
		...patch,
	});

	function withRequests() {
		const evidence = fakeEvidence();
		const rows = [
			request("r1", "2026-07-02T00:00:00.000Z", [["2026-07-02T00:00:00.000Z", "submit", "submitted"], ["2026-07-04T00:00:00.000Z", "approve", "approved"]], {
				name: `<b onmouseover=x>"Claude"</b>`,
				owner: "=cmd|' /C calc'!A0",
			}),
			request("r2", "2026-09-01T00:00:00.000Z", [["2026-09-01T00:00:00.000Z", "submit", "submitted"]], { status: "submitted", effects: [], decidedAt: null }),
		];
		(evidence as unknown as { intake: unknown }).intake = intakeForPeriod(rows as never, query.from, query.to);
		return evidence;
	}

	it("carries the period's requests and decisions as JSON and CSV, defusing what people typed", async () => {
		const files = unzip(zipBuffer((await assemblePackage(ctx, query, withRequests(), null, NOW, "evp_i")).entries, NOW));
		const json = JSON.parse(files.get("ai-requests.json")!.toString());
		expect(json.summary).toEqual({ submitted: 2, approved: 1, rejected: 0, withdrawn: 0, openAtEnd: 1, overdueAtEnd: 1 });
		expect(json.requests.map((r: { id: string; statusAtEnd: string }) => [r.id, r.statusAtEnd])).toEqual([
			["r1", "approved"],
			["r2", "submitted"],
		]);
		const csv = files.get("ai-requests.csv")!.toString();
		expect(csv).toContain("'=cmd|' /C calc'!A0");
		expect(csv).toContain("approved_models:applied:model_added");
		expect(csv).not.toMatch(/,=cmd/);
	});

	it("adds an AI requests section to the report, escaped, with what each decision changed", async () => {
		const m = getMessage();
		const html = unzip(zipBuffer((await assemblePackage(ctx, query, withRequests(), null, NOW, "evp_i")).entries, NOW)).get("report.html")!.toString();
		expect(html).toContain(m.EVIDENCE_REPORT_INTAKE);
		expect(html).toContain(m.EVIDENCE_REPORT_INTAKE_SUMMARY(2, 1, 0, 1, 1));
		expect(html).toContain("&lt;b onmouseover=x&gt;&quot;Claude&quot;&lt;/b&gt;");
		expect(html).not.toContain("<b onmouseover");
		expect(html).toContain(m.INTAKE_EFFECT_LABELS["approved_models/model_added"]);
	});

	it("says there were none when no request falls in the period", async () => {
		const html = unzip(zipBuffer((await build()).entries, NOW)).get("report.html")!.toString();
		expect(html).toContain(getMessage().EVIDENCE_REPORT_INTAKE_SUMMARY(0, 0, 0, 0, 0));
	});
});

describe("limits", () => {
	it("refuses a package larger than the limit with a message, rather than producing it", async () => {
		const evidence = fakeEvidence();
		(evidence.policy.enforcement as { settings: unknown }).settings = { padding: "x".repeat(EVIDENCE_LIMITS.totalBytes) };
		await expect(assemblePackage(ctx, query, evidence, null, NOW)).rejects.toThrow(EvidenceLimitError);
	});
});

describe("zip", () => {
	it("computes the standard CRC-32", () => {
		expect(crc32(bytes("123456789")).toString(16)).toBe("cbf43926");
	});

	it("refuses unsafe and duplicate entry names", () => {
		expect(() => zipBuffer([{ path: "../escape.txt", data: bytes("x") }])).toThrow();
		expect(() => zipBuffer([{ path: "/abs.txt", data: bytes("x") }])).toThrow();
		expect(() => zipBuffer([{ path: "a.txt", data: bytes("x") }, { path: "a.txt", data: bytes("y") }])).toThrow();
	});
});

// SHIELD: NIST AI RMF — the statement cites its source and coverage, and the signed manifest covers it.
describe("a NIST AI RMF package", () => {
	it("carries all 72 subcategories, the statement's source and coverage, and the coverage in the report", async () => {
		const evidence = fakeEvidence();
		const nist = buildControlsExport(goodEvidence(), "90d", "nist_ai_rmf", [], "cfg_a");
		evidence.controls = { ...evidence.controls, frameworks: nist.frameworks };
		evidence.soa = nist.frameworks[0].controls.map((c) => c.soa!);
		const pkg = await assemblePackage(ctx, { ...query, framework: "nist_ai_rmf" }, evidence, evidenceSigner(signingEnv), NOW, "evp_test0002");
		const files = unzip(zipBuffer(pkg.entries, NOW));
		const statement = JSON.parse(files.get("statement-of-applicability.json")!.toString("utf8"));
		expect(statement).toEqual(
			expect.objectContaining({
				framework: "nist_ai_rmf",
				attestable: true,
				source: expect.objectContaining({ document: "NIST AI 100-1", version: "1.0" }),
				coverage: expect.objectContaining({ controls: 72, withStatus: 72, decided: 72 }),
			})
		);
		expect(statement.entries).toHaveLength(72);
		const status = JSON.parse(files.get("control-status.json")!.toString("utf8"));
		expect(status.frameworks[0].controls).toHaveLength(72);
		const entry = pkg.manifest.files.find((f) => f.path === "statement-of-applicability.json")!;
		expect(entry.sha256).toBe(sha256Hex(files.get("statement-of-applicability.json")!));
		expect(pkg.manifest.signature).toEqual(expect.objectContaining({ signed: true }));
		expect(files.get("report.html")!.toString()).toContain("72 of 72 subcategories have a status");
	});
});

describe("period", () => {
	const params = (q: Record<string, string>) => new URLSearchParams(q);

	it("defaults to ISO/IEC 42001 and the last 90 days ending yesterday", () => {
		expect(parseEvidenceQuery(params({}), NOW)).toEqual([null, { framework: "iso_42001", from: "2026-07-12", to: "2026-10-09" }]);
	});

	it("accepts every framework the Controls screen has", () => {
		for (const framework of ["eu_ai_act", "nist_ai_rmf", "owasp_asi", "iso_42001"]) {
			expect(parseEvidenceQuery(params({ framework }), NOW)[1]?.framework).toBe(framework);
		}
		expect(parseEvidenceQuery(params({ framework: "made_up" }), NOW)[1]).toBeNull();
	});

	it("allows at most 366 days, ending no later than yesterday, inside the history kept", () => {
		expect(parseEvidenceQuery(params({ from: "2025-10-09", to: "2026-10-09" }), NOW)[1]).toEqual({ framework: "iso_42001", from: "2025-10-09", to: "2026-10-09" });
		expect(parseEvidenceQuery(params({ from: "2025-10-08", to: "2026-10-09" }), NOW)[1]).toBeNull();
		expect(parseEvidenceQuery(params({ from: "2026-10-01", to: "2026-10-10" }), NOW)[1]).toBeNull();
		expect(parseEvidenceQuery(params({ from: "2020-01-01", to: "2020-01-31" }), NOW)[1]).toBeNull();
		expect(parseEvidenceQuery(params({ from: "2026-09-10", to: "2026-09-01" }), NOW)[1]).toBeNull();
		expect(parseEvidenceQuery(params({ from: "2026-02-30", to: "2026-03-01" }), NOW)[1]).toBeNull();
		expect(parseEvidenceQuery(params({ from: "2026-09-01" }), NOW)[1]).toBeNull();
		expect(parseEvidenceQuery(params({ from: "2026-09-01'; drop", to: "2026-09-02" }), NOW)[1]).toBeNull();
	});

	it("measures the live status over the shortest window that covers the period", async () => {
		expect(daysInPeriod({ from: "2026-09-01", to: "2026-09-30" })).toBe(30);
		expect(statusPeriodFor({ from: "2026-09-24", to: "2026-09-30" })).toBe("7d");
		expect(statusPeriodFor({ from: "2026-09-01", to: "2026-09-30" })).toBe("30d");
		expect(statusPeriodFor({ from: "2026-01-01", to: "2026-09-30" })).toBe("90d");
	});
});

describe("verify", () => {
	let pkg: AssembledPackage;
	let signature: string;
	const keys = publishedEvidenceKeys(signingEnv);
	beforeAll(async () => {
		pkg = await build();
		signature = pkg.signature!.toString("base64");
	});
	const record = (manifestSha256: string | null) => async () => (manifestSha256 ? { manifestSha256, createdAt: NOW } : null);

	it("says a known, correctly signed package checks out", async () => {
		const [err, result] = await verifyEvidence({ manifest: pkg.manifestText, signature }, keys, record(pkg.manifestSha256));
		expect(err).toBeNull();
		expect(result).toEqual(expect.objectContaining({ valid: true, signature: "valid", record: "known", packageId: "evp_test0001", keyId: "2026-10" }));
	});

	it("takes signature.json's text in place of the raw signature", async () => {
		const info = JSON.stringify({ algorithm: "Ed25519", keyId: "2026-10", signature });
		const [, result] = await verifyEvidence({ manifest: pkg.manifestText, signature: info }, keys, record(pkg.manifestSha256));
		expect(result?.signature).toBe("valid");
		expect(signatureBytes("not base64!")).toBeNull();
	});

	it("says an unknown package is unknown, and a changed one is changed", async () => {
		expect((await verifyEvidence({ manifest: pkg.manifestText, signature }, keys, record(null)))[1]).toEqual(
			expect.objectContaining({ valid: false, signature: "valid", record: "unknown" })
		);
		const tampered = pkg.manifestText.replace('"name": "production"', '"name": "staging"');
		expect((await verifyEvidence({ manifest: tampered, signature }, keys, record(pkg.manifestSha256)))[1]).toEqual(
			expect.objectContaining({ valid: false, signature: "invalid", record: "mismatch" })
		);
	});

	it("checks an unsigned package against the record alone", async () => {
		const unsigned = await build({});
		expect((await verifyEvidence({ manifest: unsigned.manifestText }, [], record(unsigned.manifestSha256)))[1]).toEqual(
			expect.objectContaining({ valid: true, signature: "unsigned", record: "known" })
		);
	});

	it("refuses what is not a manifest, and malformed bodies", async () => {
		expect((await verifyEvidence({ manifest: '{"hello":1}' }, keys, record(null)))[0]).toBe(getMessage().EVIDENCE_VERIFY_NOT_MANIFEST);
		expect(parseVerifyBody(null)[0]).toBe(getMessage().MALFORMED_INPUTS);
		expect(parseVerifyBody({ manifest: "" })[0]).toBe(getMessage().EVIDENCE_VERIFY_NO_MANIFEST);
		expect(parseVerifyBody({ manifest: "x".repeat(1024 * 1024 + 1) })[0]).toBe(getMessage().EVIDENCE_VERIFY_NO_MANIFEST);
		expect(parseVerifyBody({ manifest: "{}", signature: 5 })[0]).toBe(getMessage().EVIDENCE_VERIFY_BAD_SIGNATURE);
	});
});

// SHIELD: AI account identity — personal and company AI accounts, masked identifiers only.
describe("AI accounts", () => {
	it("lists the accounts in the manifest with masked identifiers, and no names of people or computers", async () => {
		const pkg = await build();
		const files = unzip(zipBuffer(pkg.entries, NOW));
		const listed = pkg.manifest.files.map((f) => f.path);
		expect(listed).toEqual(expect.arrayContaining(["ai-accounts.csv", "ai-accounts.json"]));
		const json = JSON.parse(files.get("ai-accounts.json")!.toString());
		expect(json.summary).toMatchObject({ total: 2, company: 1, personal: 1 });
		expect(json.accounts.map((a: { identifier: string }) => a.identifier)).toEqual(["j•••@personal-mail.example", "s•••@company.example"]);
		const text = files.get("ai-accounts.json")!.toString() + files.get("ai-accounts.csv")!.toString();
		for (const leaked of ["sam@company.example", "jo.example", "sam.example", "JO-MBP", "SAM-WIN"]) expect(text).not.toContain(leaked);
	});
});

// SHIELD: data lineage — counts by classification and outcome; no node is named.
describe("data lineage", () => {
	it("adds the period's lineage summary, listed and hashed, with classifications and counts only", async () => {
		const pkg = await build();
		const files = unzip(zipBuffer(pkg.entries, NOW));
		const entry = pkg.manifest.files.find((f) => f.path === "data-lineage-summary.json")!;
		expect(entry).toBeTruthy();
		expect(entry.sha256).toBe(sha256Hex(files.get("data-lineage-summary.json")!));
		const json = JSON.parse(files.get("data-lineage-summary.json")!.toString());
		expect(json).toMatchObject({ period: { from: "2026-07-01", to: "2026-09-29" }, flows: 3, sensitiveFlows: 2, unownedSensitiveClassifications: ["email"] });
		expect(json.classifications.map((c: { key: string }) => c.key)).toEqual(["pii", "email"]);
		expect(Object.keys(json)).not.toEqual(expect.arrayContaining(["flowsList", "nodes", "sourcesList"]));
	});

	it("leaves the file out when lineage could not be read", async () => {
		const pkg = await assemblePackage(ctx, query, { ...fakeEvidence(), dataLineage: null }, evidenceSigner(signingEnv), NOW, "evp_test0002");
		expect(pkg.manifest.files.map((f) => f.path)).not.toContain("data-lineage-summary.json");
	});
});

// SHIELD: dataset registry — the register summary, listed, hashed and signed; never the free text.
describe("dataset register", () => {
	it("adds the register summary, listed and hashed, with choices and recorded items but no free text", async () => {
		const { FREE_TEXT_MARKERS } = await import("../../../../../../test-support/datasets");
		const pkg = await build();
		const files = unzip(zipBuffer(pkg.entries, NOW));
		const entry = pkg.manifest.files.find((f) => f.path === "dataset-register.json")!;
		expect(entry).toBeTruthy();
		expect(entry.sha256).toBe(sha256Hex(files.get("dataset-register.json")!));
		const text = files.get("dataset-register.json")!.toString();
		const json = JSON.parse(text);
		expect(json.summary).toMatchObject({ total: 2, approved: 1, proposed: 1, incomplete: 1, linkedSystems: 1, personalData: 2 });
		expect(json.datasets[0]).toMatchObject({ id: "ds_1", status: "approved", approvedByOther: true, provenanceRecorded: true, licenseRecorded: true, legalBasis: "legitimate_interests", checksum: "a".repeat(64), missing: [] });
		expect(json.datasets[1].missing).toEqual(expect.arrayContaining(["owner", "license"]));
		for (const marker of FREE_TEXT_MARKERS) expect(text).not.toContain(marker);
		expect(text).not.toContain("s3://bucket");
	});

	it("leaves the file out when the register could not be read", async () => {
		const pkg = await assemblePackage(ctx, query, { ...fakeEvidence(), datasets: null }, evidenceSigner(signingEnv), NOW, "evp_test0003");
		expect(pkg.manifest.files.map((f) => f.path)).not.toContain("dataset-register.json");
	});
});

// SHIELD: compliance per app — the app in the query, and the scope in the manifest.
describe("a package for one app", () => {
	const APP = { kind: "app" as const, assetKey: "otel:abc", serviceName: "checkout-api", name: "Checkout API" };
	const params = (q: Record<string, string>) => new URLSearchParams(q);

	it("reads an app key in the query, and refuses any other kind of key", () => {
		expect(parseEvidenceQuery(params({ asset: "otel:abc" }), NOW)[1]).toEqual({ framework: "iso_42001", from: "2026-07-12", to: "2026-10-09", asset: "otel:abc" });
		expect(parseEvidenceQuery(params({ asset: "otel:abc", from: "2026-09-01", to: "2026-09-30" }), NOW)[1]).toEqual(expect.objectContaining({ asset: "otel:abc" }));
		for (const asset of ["tool:cursor", "otel:", "vendor:openai"]) expect(parseEvidenceQuery(params({ asset }), NOW)[1]).toBeNull();
	});

	it("puts the scope in the signed manifest, and splits every listed file between the app and the environment", async () => {
		const pkg = await assemblePackage({ ...ctx, app: APP }, query, fakeEvidence(), evidenceSigner(signingEnv), NOW, "evp_app00001");
		expect(pkg.manifest.scope).toEqual(expect.objectContaining({ kind: "app", assetKey: "otel:abc", name: "Checkout API", serviceName: "checkout-api" }));
		const listed = pkg.manifest.files.map((f) => f.path).filter((p) => p !== "SHA256SUMS");
		expect([...pkg.manifest.scope!.appScopedFiles, ...pkg.manifest.scope!.organizationWideFiles].sort()).toEqual([...listed].sort());
		expect(pkg.manifest.scope!.appScopedFiles).toContain("control-status.json");
		expect(pkg.manifest.scope!.organizationWideFiles).toContain("policy-settings.json");
		// Round-trips byte for byte, and the signature covers it.
		expect(serialiseManifest(parseManifest(pkg.manifestText)!)).toBe(pkg.manifestText);
		expect(checkManifestSignature(bytes(pkg.manifestText), "2026-10", pkg.signature, publishedEvidenceKeys(signingEnv))).toBe("valid");
		expect(pkg.fileName).toMatch(/^shield360-evidence_iso_42001_app-checkout-api_2026-07-01_2026-09-29_/);
	});

	it("refuses a manifest whose scope is not an app's", async () => {
		const pkg = await assemblePackage({ ...ctx, app: APP }, query, fakeEvidence(), null, NOW, "evp_app00002");
		const raw = JSON.parse(pkg.manifestText);
		expect(parseManifest(JSON.stringify({ ...raw, scope: { ...raw.scope, kind: "environment" } }))).toBeNull();
		expect(parseManifest(JSON.stringify({ ...raw, scope: { ...raw.scope, appScopedFiles: "all" } }))).toBeNull();
		expect(parseManifest(JSON.stringify({ ...raw, scope: null }))).toBeNull();
		const { scope: _scope, ...withoutScope } = raw;
		expect(parseManifest(JSON.stringify(withoutScope))).not.toBeNull();
	});
});
