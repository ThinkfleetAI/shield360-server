/**
 * @jest-environment node
 *
 * SHIELD: code security — what scans give governance. The inventory reads the
 * AI components of the latest scans in its lookback; the controls read whether
 * each target was scanned recently and which severe findings are still open
 * past the triage window. Every read is the one environment's.
 */
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		codeScan: { groupBy: jest.fn() },
		codeScanComponent: { findMany: jest.fn(), count: jest.fn() },
		codeScanFinding: { findMany: jest.fn() },
		codeFindingStatus: { findMany: jest.fn() },
	},
}));

import prisma from "@/lib/prisma";
import { readCodeAiComponents, readCodeScanEvidence } from "@/lib/security/code/governance";

const p = prisma as unknown as Record<string, Record<string, jest.Mock>>;
const NOW = new Date("2026-11-03T00:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

beforeEach(() => jest.clearAllMocks());

describe("readCodeAiComponents", () => {
	it("groups each scan's AI components by target, once each, for this environment", async () => {
		const scan = { targetType: "filesystem", targetName: "orders", createdAt: daysAgo(1) };
		p.codeScanComponent.findMany.mockResolvedValue([
			{ app: "orders", name: "openai", version: "4.0.0", ecosystem: "npm", scanId: "s1", scan },
			{ app: "orders", name: "openai", version: "4.0.0", ecosystem: "npm", scanId: "s1", scan },
			{ app: "orders", name: "@langchain/core", version: "0.3.0", ecosystem: "npm", scanId: "s1", scan },
		]);
		const out = await readCodeAiComponents("cfg_a", daysAgo(90));
		expect(out).toEqual([{ app: "orders", targetType: "filesystem", targetName: "orders", scannedAt: daysAgo(1).toISOString(), components: ["npm:@langchain/core@0.3.0", "npm:openai@4.0.0"], count: 2 }]);
		expect(p.codeScanComponent.findMany.mock.calls[0][0].where).toEqual({ databaseConfigId: "cfg_a", aiComponent: true, scan: { createdAt: { gte: daysAgo(90) } } });
	});
});

describe("readCodeScanEvidence", () => {
	const target = (app: string, at: Date) => ({ app, targetType: "image", targetName: `${app}:1`, _max: { createdAt: at } });

	it("says nothing is current when every scan is older than the age limit, without reading findings", async () => {
		p.codeScan.groupBy.mockResolvedValue([target("orders", daysAgo(45))]);
		expect(await readCodeScanEvidence("cfg_a", NOW)).toMatchObject({ targets: 1, current: 0, stale: ["orders · orders:1"] });
		expect(p.codeScanFinding.findMany).not.toHaveBeenCalled();
	});

	it("counts open severe findings, overdue past the triage window, leaving out decided ones", async () => {
		p.codeScan.groupBy.mockResolvedValue([target("orders", daysAgo(2)), target("legacy", daysAgo(60))]);
		p.codeScanComponent.count.mockResolvedValue(4);
		p.codeFindingStatus.findMany.mockResolvedValue([{ fingerprint: "accepted" }]);
		p.codeScanFinding.findMany.mockResolvedValue([
			{ fingerprint: "old", firstSeenAt: daysAgo(40), scan: { createdAt: daysAgo(2) } },
			{ fingerprint: "new", firstSeenAt: daysAgo(5), scan: { createdAt: daysAgo(2) } },
			{ fingerprint: "accepted", firstSeenAt: daysAgo(90), scan: { createdAt: daysAgo(2) } },
		]);
		const e = await readCodeScanEvidence("cfg_a", NOW);
		expect(e).toEqual({ targets: 2, current: 1, stale: ["legacy · legacy:1"], aiComponents: 4, openSevere: 2, overdue: 1, triageDays: 30, maxAgeDays: 30 });
		expect(p.codeScan.groupBy.mock.calls[0][0].where).toEqual({ databaseConfigId: "cfg_a", createdAt: { lte: NOW } });
		const where = p.codeScanFinding.findMany.mock.calls[0][0].where;
		expect(where.databaseConfigId).toBe("cfg_a");
		expect(where.OR).toEqual([{ kind: { in: ["vulnerability", "code"] }, severity: { in: ["CRITICAL", "HIGH"] } }, { kind: "secret" }]);
		expect(p.codeFindingStatus.findMany.mock.calls[0][0].where).toEqual({ databaseConfigId: "cfg_a", status: { in: ["fixed", "accepted_risk"] } });
	});
});
