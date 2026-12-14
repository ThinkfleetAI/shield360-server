/**
 * @jest-environment node
 *
 * The Applications & agents table hides a controller-only column (system,
 * the two observability switches, actions) when every row leaves it empty,
 * and shows it as soon as one row fills it.
 */
import { emptyControllerColumns } from "@/lib/platform/agents/service-columns";

const sdk = { source: "sdk" as const, controller_service_id: null };
const coding = { source: "coding" as const, controller_service_id: null };
const managed = { source: "controller" as const, controller_service_id: "svc-1" };

describe("emptyControllerColumns", () => {
	it("hides every controller-only column when no row is controller-managed", () => {
		expect(Array.from(emptyControllerColumns([sdk, sdk] as any)).sort()).toEqual(
			["agentObservability", "aiObservability", "lifecycle", "system"].sort()
		);
	});

	it("keeps them all when one row is controller-managed", () => {
		expect(emptyControllerColumns([sdk, managed] as any).size).toBe(0);
	});

	it("keeps the system column for rows that are not SDK-only", () => {
		expect(Array.from(emptyControllerColumns([sdk, coding] as any)).sort()).toEqual(["agentObservability", "aiObservability", "lifecycle"].sort());
	});

	it("hides nothing while there are no rows", () => {
		expect(emptyControllerColumns([]).size).toBe(0);
	});
});
