/**
 * @jest-environment node
 */

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn() }));
jest.mock("@/lib/platform/agent-gateway/vault", () => ({ readVaultKey: jest.fn() }));

import { wantsHistory, windowOf } from "@/lib/platform/spend/sync";

const now = new Date("2026-09-18T19:00:00Z");

describe("how far back a spend sync reads", () => {
	it("reads the vendor's whole history until that has been done once", () => {
		expect(windowOf("openai_costs", {}, now).start.toISOString()).toBe("2020-06-01T00:00:00.000Z");
		expect(windowOf("anthropic_costs", { backfill: true }, now).start.toISOString()).toBe("2023-01-01T00:00:00.000Z");
	});

	it("then re-reads only the chosen number of days", () => {
		const w = windowOf("openai_costs", { backfill: false, lookbackDays: "7" }, now);
		expect(w.end.toISOString()).toBe("2026-09-19T00:00:00.000Z");
		expect(w.start.toISOString()).toBe("2026-09-12T00:00:00.000Z");
	});

	it("never imports history for seat vendors, which only know today's seats", () => {
		expect(wantsHistory("github_copilot", {})).toBe(false);
		expect(windowOf("cursor", {}, now).start.toISOString()).toBe("2026-08-19T00:00:00.000Z");
	});
});
