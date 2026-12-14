/** @jest-environment jsdom */
// SHIELD: demo — /adoption does not offer a read-only visitor a switch they cannot use.
jest.mock("@/components/(playground)/feature-page-header", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/(playground)/filter", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/(playground)/intermediate-state", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/(playground)/adoption/roi-assumptions-editor", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/(playground)/provenance/provenance-recording-card", () => ({ __esModule: true, default: () => <div data-testid="provenance-prompt" /> }));
jest.mock("@/components/(playground)/demo/demo-read-only", () => ({ useDemoReadOnly: jest.fn() }));
jest.mock("@/selectors/filter", () => ({ getFilterDetails: () => ({ timeLimit: { start: new Date(0), end: new Date(0), type: "24H" } }), getUpdateFilter: () => () => undefined }));
jest.mock("@/selectors/database-config", () => ({ getPingStatus: () => "success" }));
jest.mock("@/store", () => ({ useRootStore: (selector: (s: unknown) => unknown) => selector({}) }));
jest.mock("@/helpers/client/filter", () => ({ getFilterParamsForDashboard: () => ({}) }));
jest.mock("@/utils/hooks/useFetchWrapper", () => ({ __esModule: true, default: () => ({ data: null, error: null, fireRequest: jest.fn(), isFetched: false, isLoading: false }) }));

import { render, screen } from "@testing-library/react";
import AdoptionPage from "@/components/(playground)/adoption/adoption-page";
import { useDemoReadOnly } from "@/components/(playground)/demo/demo-read-only";

describe("the adoption page's provenance prompt", () => {
	it("is hidden in the read-only demo", () => {
		jest.mocked(useDemoReadOnly).mockReturnValue(true);
		render(<AdoptionPage />);
		expect(screen.queryByTestId("provenance-prompt")).toBeNull();
	});

	it("is offered everywhere else", () => {
		jest.mocked(useDemoReadOnly).mockReturnValue(false);
		render(<AdoptionPage />);
		expect(screen.getByTestId("provenance-prompt")).toBeTruthy();
	});
});
