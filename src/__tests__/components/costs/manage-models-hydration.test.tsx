/**
 * @jest-environment jsdom
 *
 * SHIELD: Costs → Manage models rendered a <button> inside a <button> (each
 * tooltip trigger wrapped its Button), which the browser re-nests, so the
 * server's HTML and React's tree differed and the page logged a hydration
 * error. The server HTML has no nested buttons, and does not depend on the
 * page's origin.
 */
jest.mock("posthog-js/react", () => ({ usePostHog: () => ({ capture: jest.fn() }) }));
jest.mock("@/store", () => ({
	useRootStore: (selector: (s: unknown) => unknown) =>
		selector({ databaseConfig: { list: [{ id: "cfg_1", environment: "production", isCurrent: true }] }, project: { current: { id: "p1" }, currentEnvironment: "production" } }),
}));
jest.mock("@/utils/hooks/useFetchWrapper", () => ({ __esModule: true, default: () => ({ data: null, fireRequest: jest.fn(), isLoading: false, isFetched: false }) }));
jest.mock("@/components/(playground)/openground/model-list-sidebar", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/(playground)/openground/model-editor-panel", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/(playground)/openground/sdk-usage-dialog", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/(playground)/openground/provider-editor-dialog", () => ({ __esModule: true, default: () => null }));

import { renderToString } from "react-dom/server";
import { TooltipProvider } from "@/components/ui/tooltip";
import ManageModelsSection from "@/components/(playground)/costs/manage-models-section";

describe("Manage models server render", () => {
	it("nests no button inside another", () => {
		const html = renderToString(
			<TooltipProvider>
				<ManageModelsSection />
			</TooltipProvider>
		);
		expect(html).toContain("<button");
		// Walk the tags as written: a button opened while another is still open is the bug.
		let open = 0;
		let nested = 0;
		for (const tag of html.match(/<\/?button\b/g) ?? []) {
			if (tag === "<button") {
				if (open > 0) nested += 1;
				open += 1;
			} else open -= 1;
		}
		expect(nested).toBe(0);
		expect(html).not.toContain(window.location.origin + "/api/pricing/export");
	});
});
