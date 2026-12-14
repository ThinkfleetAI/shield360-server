/**
 * @jest-environment node
 *
 * SHIELD: Microsoft 365 Copilot in the AI inventory (the product as one
 * asset, each app a related asset, people counted once whether named or only
 * hashed), in the control check, in the subscription catalogue and in the
 * person-data classification.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));

import { EMPTY_INPUT, assembleInventory } from "@/lib/platform/governance/inventory/assemble";
import { toolKey } from "@/lib/platform/governance/inventory/keys";
import { CHECKS } from "@/lib/platform/governance/controls/checks";
import { goodEvidence } from "../../../../../test-support/controls-evidence";
import { catalogFor } from "@/lib/platform/spend/mirror-seats";
import { planDefaults } from "@/lib/platform/collector/subscription-catalog";
import { classifyTable } from "@/lib/offboarding/person-sources";
import { M365_COPILOT_ACTIVITY_TABLE, M365_COPILOT_INTERACTIONS_TABLE } from "@/lib/platform/m365-copilot/constants";

const OFF = { enabled: false, providers: [], models: [] };
const row = (app: string, user: string, personKey: string, interactions = 0) => ({ app, user, personKey, interactions, first: "2026-10-01 00:00:00", last: "2026-10-10 00:00:00" });

describe("AI inventory", () => {
	const assets = assembleInventory(
		{
			...EMPTY_INPUT(),
			m365: [row("word", "ada", "ada", 4), row("chat", "ada", "ada", 2), row("excel", "grace", "grace"), row("chat", "", "a5c428831341e16241f69b31fda80cb5", 1)],
		},
		OFF,
		new Map()
	);
	const product = assets.find((a) => a.key === toolKey("Microsoft 365 Copilot"))!;

	it("lists Microsoft 365 Copilot once, by Microsoft, with each app as a related asset", () => {
		expect(product).toMatchObject({ type: "tool", name: "Microsoft 365 Copilot", vendor: "microsoft", people: ["ada", "grace"], reportedUsers: 3 });
		expect(product.related).toEqual(
			[toolKey("Microsoft 365 Copilot Chat"), toolKey("Microsoft 365 Copilot in Excel"), toolKey("Microsoft 365 Copilot in Word"), "vendor:microsoft"].sort()
		);
		expect(product.attributes?.apps).toEqual(["chat", "excel", "word"]);
		const word = assets.find((a) => a.key === toolKey("Microsoft 365 Copilot in Word"))!;
		expect(word.related).toEqual([toolKey("Microsoft 365 Copilot")]);
	});

	it("counts each person once per asset, and the interactions", () => {
		const people = product.evidence.find((e) => e.unit === "people")!;
		expect(people).toMatchObject({ source: "m365_copilot", count: 3 });
		expect(product.evidence.find((e) => e.unit === "interactions" && e.name === "Microsoft 365 Copilot")!.count).toBe(7);
		const chat = assets.find((a) => a.key === toolKey("Microsoft 365 Copilot Chat"))!;
		expect(chat.people).toEqual(["ada"]);
		expect(chat.reportedUsers).toBe(2);
		const vendor = assets.find((a) => a.key === "vendor:microsoft")!;
		expect(vendor.evidence.find((e) => e.source === "m365_copilot")!.count).toBe(3);
	});

	it("never names a person known only by hash", () => {
		for (const a of assets) expect(a.people).not.toContain("a5c428831341e16241f69b31fda80cb5");
	});
});

describe("control check", () => {
	const run = (m365Copilot: Parameters<(typeof CHECKS)["copilot.interactions_recorded"]>[0]["m365Copilot"]) => CHECKS["copilot.interactions_recorded"]({ ...goodEvidence(), m365Copilot });
	const base = { connectors: 1, auditOn: 1, failing: 0, licensed: 40, interactions: 10, labelled: 2 };

	it("is not applicable without a connector", () => {
		expect(run({ ...base, connectors: 0, auditOn: 0 }).status).toBe("not_applicable");
		expect(run(undefined).status).toBe("not_applicable");
	});

	it("is a gap while no connector reads interactions, or the one that does failed", () => {
		expect(run({ ...base, auditOn: 0 })).toMatchObject({ status: "gap", reason: expect.stringContaining("40 licenses") });
		expect(run({ ...base, failing: 1 }).status).toBe("gap");
	});

	it("is met while interactions are recorded", () => {
		expect(run(base)).toMatchObject({ status: "met", reason: expect.stringContaining("10 in the period, 2 of them") });
	});
});

describe("Finance", () => {
	it("keeps Microsoft 365 Copilot seats as a subscription at the $30 list price", () => {
		expect(catalogFor("Microsoft 365 Copilot")).toEqual({ vendor: "microsoft", plan: "m365-copilot" });
		expect(planDefaults("microsoft", "m365-copilot")).toMatchObject({ name: "Microsoft 365 Copilot", seatCostMonthly: "30" });
		// GitHub Copilot is still GitHub's.
		expect(catalogFor("Copilot Business")?.vendor).toBe("github");
	});
});

describe("person data", () => {
	it("classifies both tables as data about a person, matched by identity and user name", () => {
		for (const table of [M365_COPILOT_ACTIVITY_TABLE, M365_COPILOT_INTERACTIONS_TABLE]) {
			const c = classifyTable(table);
			expect(c.kind).toBe("person");
			if (c.kind === "person") {
				const predicate = c.source.predicate({ names: ["'ada'"], emails: ["'ada@contoso.example'"] });
				expect(predicate).toContain("lower(user) IN");
				expect(predicate).toContain("lower(user_name) IN");
				expect(c.source.tenantColumn).toBe(true);
			}
		}
	});
});
