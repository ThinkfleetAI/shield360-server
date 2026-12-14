/**
 * @jest-environment node
 *
 * SHIELD: code security — a new scan keeps each finding's first sighting:
 * a fingerprint the environment already held keeps the earliest time it was
 * seen, a new one is first seen by this scan, and only this environment's
 * rows are consulted.
 */
const tx = {
	codeScan: { findMany: jest.fn(), create: jest.fn(), deleteMany: jest.fn() },
	codeScanFinding: { findMany: jest.fn(), createMany: jest.fn(), deleteMany: jest.fn() },
	codeScanComponent: { createMany: jest.fn(), deleteMany: jest.fn() },
};
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)) } }));
const mockNotify = jest.fn();
jest.mock("@/lib/security/code/alerts", () => ({ ...jest.requireActual("@/lib/security/code/alerts"), notifyNewCodeFindings: (...args: unknown[]) => mockNotify(...args) }));

import { saveCodeScan } from "@/lib/security/code/scans";
import type { CodeScanInput } from "@/lib/security/code/scan-input";

const finding = (fingerprint: string) => ({
	kind: "vulnerability" as const,
	fingerprint,
	ruleId: "CVE-1",
	aliases: [],
	packageName: "p",
	packageVersion: "1",
	fixedVersion: null,
	ecosystem: "npm",
	purl: null,
	severity: "HIGH" as const,
	cvss: null,
	title: "t",
	cwe: [],
	publishedAt: null,
	file: "f",
	line: null,
	resolution: null,
	aiComponent: false,
});

const scan: CodeScanInput = { app: "orders", targetType: "filesystem", targetName: "orders", commit: null, branch: null, scanner: "trivy", scannerVersion: "0.76.1", truncated: false, components: [], findings: [finding("a".repeat(32)), finding("b".repeat(32))] };
const NOW = new Date("2026-11-03T00:00:00Z");

beforeEach(() => {
	jest.clearAllMocks();
	tx.codeScan.findMany.mockResolvedValue([{ id: "old" }]);
	tx.codeScan.create.mockResolvedValue({ id: "new", createdAt: NOW });
	tx.codeScanFinding.findMany.mockResolvedValue([
		{ fingerprint: "a".repeat(32), firstSeenAt: new Date("2026-09-01T00:00:00Z"), scan: { createdAt: new Date("2026-10-01T00:00:00Z") } },
		{ fingerprint: "a".repeat(32), firstSeenAt: null, scan: { createdAt: new Date("2026-08-01T00:00:00Z") } },
	]);
});

it("carries the earliest sighting forward and stamps new findings with this scan", async () => {
	await saveCodeScan("cfg_a", scan, "api-key");
	expect(tx.codeScanFinding.findMany.mock.calls[0][0].where).toEqual({ databaseConfigId: "cfg_a", fingerprint: { in: ["a".repeat(32), "b".repeat(32)] }, scanId: { not: "new" } });
	const rows = tx.codeScanFinding.createMany.mock.calls[0][0].data;
	expect(rows.map((r: { firstSeenAt: Date }) => r.firstSeenAt.toISOString())).toEqual(["2026-08-01T00:00:00.000Z", NOW.toISOString()]);
	expect(rows[0]).toMatchObject({ databaseConfigId: "cfg_a", scanId: "new", app: "orders" });
	expect(tx.codeScanFinding.deleteMany).toHaveBeenCalledWith({ where: { databaseConfigId: "cfg_a", scanId: { in: ["old"] } } });
});

it("counts code findings on their own, not as vulnerabilities", async () => {
	const withCode: CodeScanInput = { ...scan, findings: [finding("a".repeat(32)), { ...finding("c".repeat(32)), kind: "code", severity: "CRITICAL", packageName: null, ecosystem: null }] };
	const saved = await saveCodeScan("cfg_a", withCode, "api-key");
	expect(saved.counts).toMatchObject({ critical: 0, high: 1, codeFindings: 1 });
	expect(tx.codeScan.create.mock.calls[0][0].data).toMatchObject({ critical: 0, high: 1, codeFindings: 1 });
});

// SHIELD: code cost — cost findings are stored but never counted as security findings.
it("stores cost findings without counting them in the scan's security counts", async () => {
	const withCost: CodeScanInput = { ...scan, findings: [finding("a".repeat(32)), { ...finding("d".repeat(32)), kind: "cost", ruleId: "cost.select-star", severity: "MEDIUM", packageName: null, ecosystem: null }] };
	const saved = await saveCodeScan("cfg_a", withCost, "api-key");
	expect(saved.counts).toMatchObject({ critical: 0, high: 1, medium: 0, codeFindings: 0 });
	expect(tx.codeScanFinding.createMany.mock.calls[0][0].data.map((r: { kind: string }) => r.kind)).toEqual(["vulnerability", "cost"]);
});

// SHIELD: code security alerts — only critical and high findings the environment never held.
it("alerts on the new high finding only, once the scan is stored", async () => {
	await saveCodeScan("cfg_a", scan, "api-key");
	expect(mockNotify).toHaveBeenCalledTimes(1);
	const [tenant, target, scanId, fresh] = mockNotify.mock.calls[0];
	expect(tenant).toBe("cfg_a");
	expect(target).toMatchObject({ app: "orders", targetType: "filesystem" });
	expect(scanId).toBe("new");
	expect(fresh.map((f: { fingerprint: string }) => f.fingerprint)).toEqual(["b".repeat(32)]);
});

it("passes nothing to alert on when every serious finding was held before", async () => {
	await saveCodeScan("cfg_a", { ...scan, findings: [finding("a".repeat(32)), { ...finding("d".repeat(32)), severity: "MEDIUM" }] }, "api-key");
	expect(mockNotify.mock.calls[0][3]).toEqual([]);
});
