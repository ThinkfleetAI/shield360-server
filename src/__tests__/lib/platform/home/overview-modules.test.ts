/**
 * @jest-environment node
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(async () => { throw new Error("must not be read"); }) }));

import { getHomeOverview } from "@/lib/platform/home/overview";
import { SECTION_MODULES } from "@/lib/platform/home/overview-types";

// SHIELD: product modules — Home reads no area of a module the organisation
// does not hold; each comes back as a teaser naming the module.

const window = { start: new Date("2026-10-01T00:00:00Z"), end: new Date("2026-10-08T00:00:00Z") };

describe("Home overview and modules", () => {
	it("answers module_locked for areas outside the organization's modules, without reading them", async () => {
		const { sections } = await getHomeOverview({
			tenantId: "cfg-1",
			window: window as never,
			zone: "UTC",
			caller: { userId: "u1", organisationId: "org-1", permissions: ["*"], modules: ["developer"] },
			sections: ["cost", "visibility", "compliance", "agents"],
		});
		expect(sections.cost).toEqual({ status: "module_locked", module: "finance" });
		expect(sections.visibility).toEqual({ status: "module_locked", module: "security" });
		expect(sections.compliance).toEqual({ status: "module_locked", module: "compliance" });
		expect(sections.agents).toEqual({ status: "module_locked", module: "security" });
	});

	it("places every card in a module or the platform", () => {
		expect(SECTION_MODULES).toEqual({
			cost: "finance",
			visibility: "security",
			compliance: "compliance",
			apps: "observability",
			agents: "security",
			build: "observability",
			fleet: "core",
			alerts: "core",
		});
	});
});
