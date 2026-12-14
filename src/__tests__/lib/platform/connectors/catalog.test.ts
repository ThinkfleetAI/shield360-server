const mockEnsureConnectorsRegistered = jest.fn();
const mockAvailableSourceTypeDescriptors = jest.fn();
const mockAvailableMemoryTypeDescriptors = jest.fn();
const mockAvailableScannerTypeDescriptors = jest.fn();
const mockAvailableInspectionTypeDescriptors = jest.fn();
const mockIsVisibleConnectorType = jest.fn();
const mockConnectorIconPath = jest.fn();

jest.mock("@/lib/platform/connectors/bootstrap", () => ({
	ensureConnectorsRegistered: (...a: unknown[]) => mockEnsureConnectorsRegistered(...a),
}));

jest.mock("@/lib/telemetry-source-crud", () => ({
	availableSourceTypeDescriptors: (...a: unknown[]) => mockAvailableSourceTypeDescriptors(...a),
}));

jest.mock("@/lib/platform/connectors/memory/crud", () => ({
	availableMemoryTypeDescriptors: (...a: unknown[]) => mockAvailableMemoryTypeDescriptors(...a),
}));

jest.mock("@/lib/platform/connectors/scanner/crud", () => ({
	availableScannerTypeDescriptors: (...a: unknown[]) => mockAvailableScannerTypeDescriptors(...a),
}));

jest.mock("@/lib/platform/connectors/inspection/crud", () => ({
	availableInspectionTypeDescriptors: (...a: unknown[]) =>
		mockAvailableInspectionTypeDescriptors(...a),
}));

jest.mock("@/lib/platform/connectors/documents/descriptors", () => ({
	availableDocumentTypeDescriptors: () => [],
}));

jest.mock("@/lib/platform/connectors/identity/descriptors", () => ({
	availableIdentityTypeDescriptors: () => [],
}));

jest.mock("@/lib/platform/connectors/spend/descriptors", () => ({
	availableSpendTypeDescriptors: () => [],
}));

jest.mock("@/lib/platform/connectors/billing/descriptors", () => ({
	availableBillingTypeDescriptors: () => [],
}));

jest.mock("@/lib/platform/connectors/email-security/descriptors", () => ({
	availableEmailSecurityTypeDescriptors: () => [],
}));

jest.mock("@/lib/platform/connectors/visible-types", () => ({
	isVisibleConnectorType: (...a: unknown[]) => mockIsVisibleConnectorType(...a),
}));

jest.mock("@/lib/platform/connectors/icons", () => ({
	connectorIconPath: (...a: unknown[]) => mockConnectorIconPath(...a),
}));

import { availableConnectorTypeDescriptors } from "@/lib/platform/connectors/catalog";
import { CONNECTOR_SETUP_GUIDES } from "@/lib/platform/connectors/setup-guides";

beforeEach(() => {
	jest.clearAllMocks();
	mockAvailableSourceTypeDescriptors.mockReturnValue([]);
	mockAvailableMemoryTypeDescriptors.mockReturnValue([]);
	mockAvailableScannerTypeDescriptors.mockReturnValue([]);
	mockAvailableInspectionTypeDescriptors.mockReturnValue([]);
	mockIsVisibleConnectorType.mockReturnValue(true);
});

describe("availableConnectorTypeDescriptors", () => {
	it("registers connectors before building the catalog", () => {
		availableConnectorTypeDescriptors();
		expect(mockEnsureConnectorsRegistered).toHaveBeenCalledTimes(1);
	});

	it("merges category/scope onto datasource descriptors and keeps an existing icon", () => {
		mockAvailableSourceTypeDescriptors.mockReturnValue([
			{ type: "tempo", displayName: "Tempo", icon: "/icons/tempo.svg" },
		]);

		const result = availableConnectorTypeDescriptors();

		expect(result).toEqual([
			expect.objectContaining({
				type: "tempo",
				icon: "/icons/tempo.svg",
				category: "datasource",
				scope: "project",
			}),
		]);
		expect(mockConnectorIconPath).not.toHaveBeenCalled();
	});

	it("falls back to connectorIconPath when a datasource descriptor has no icon", () => {
		mockAvailableSourceTypeDescriptors.mockReturnValue([
			{ type: "loki", displayName: "Loki" },
		]);
		mockConnectorIconPath.mockReturnValue("/icons/loki.svg");

		const result = availableConnectorTypeDescriptors();

		expect(mockConnectorIconPath).toHaveBeenCalledWith("loki");
		expect(result).toEqual([
			expect.objectContaining({ type: "loki", icon: "/icons/loki.svg" }),
		]);
	});

	it("passes memory descriptors through, adding only the setup guide", () => {
		mockAvailableMemoryTypeDescriptors.mockReturnValue([
			{ type: "mem0", displayName: "Mem0", category: "memory", scope: "project" },
		]);

		const result = availableConnectorTypeDescriptors();

		expect(result).toEqual([
			{
				type: "mem0",
				displayName: "Mem0",
				category: "memory",
				scope: "project",
				setupGuide: CONNECTOR_SETUP_GUIDES.mem0,
			},
		]);
	});

	it("attaches each type's setup guide, and none to a type without one", () => {
		mockAvailableMemoryTypeDescriptors.mockReturnValue([
			{ type: "zep", displayName: "Zep" },
			{ type: "unknown-memory", displayName: "Unknown" },
		]);

		const [zep, unknown] = availableConnectorTypeDescriptors();

		expect(zep.setupGuide).toEqual({ page: "latest/shield360/connectors/memory", anchor: "set-up-zep" });
		expect(unknown.setupGuide).toBeUndefined();
	});

	it("filters out hidden connector types", () => {
		mockAvailableSourceTypeDescriptors.mockReturnValue([
			{ type: "tempo", displayName: "Tempo", icon: "/icons/tempo.svg" },
			{ type: "datadog", displayName: "Datadog", icon: "/icons/datadog.svg" },
		]);
		mockAvailableMemoryTypeDescriptors.mockReturnValue([
			{ type: "mem0", displayName: "Mem0" },
		]);
		mockIsVisibleConnectorType.mockImplementation((type: unknown) => type !== "datadog");

		const result = availableConnectorTypeDescriptors();

		expect(result.map((descriptor) => descriptor.type)).toEqual(["tempo", "mem0"]);
	});

	it("includes inspection descriptors, so a sensitive-data connector is offered", () => {
		mockAvailableInspectionTypeDescriptors.mockReturnValue([
			{
				type: "builtin-inspection",
				category: "inspection",
				displayName: "Built-in detector",
				scope: "project",
				configFields: [],
				capabilities: { entities: ["email"], sendsContentOffPremise: false },
			},
		]);

		expect(availableConnectorTypeDescriptors()).toEqual([
			expect.objectContaining({
				type: "builtin-inspection",
				category: "inspection",
			}),
		]);
	});
});
