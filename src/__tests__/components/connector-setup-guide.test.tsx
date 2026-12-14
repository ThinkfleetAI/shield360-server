/**
 * @jest-environment jsdom
 */
import { render, screen, within } from "@testing-library/react";
import getMessage from "@/constants/messages";
import { DOCS_BASE_URL } from "@/constants/documentation-links";
import { availableIdentityTypeDescriptors } from "@/lib/platform/connectors/identity/descriptors";
import { availableSpendTypeDescriptors } from "@/lib/platform/connectors/spend/descriptors";

jest.mock("next/navigation", () => ({
	usePathname: () => "/connectors",
	useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
	useSearchParams: () => new URLSearchParams(""),
}));

jest.mock("@/store", () => ({
	useRootStore: (selector: (state: unknown) => unknown) => selector({}),
}));

jest.mock("@/utils/api", () => ({
	getRequestHeaders: (headers?: Record<string, string>) => headers || {},
}));

jest.mock("@/components/(playground)/scanner/scanner-runtime-panel", () => ({
	__esModule: true,
	default: () => null,
}));

jest.mock("@/components/(playground)/database-config/database-config-page", () => ({
	__esModule: true,
	default: () => null,
}));

import ConnectorSetupGuide, { ConnectorFieldHelpLink } from "@/components/(playground)/telemetry-source/connector-setup-guide";
import { SourceFormDialog } from "@/components/(playground)/telemetry-source/data-sources-page";

const messages = getMessage();

beforeEach(() => {
	global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ environments: [], keys: [] }) }) as unknown as typeof fetch;
});

describe("ConnectorSetupGuide", () => {
	it("links to the connector's guide in a new tab and lists what you'll need", () => {
		render(<ConnectorSetupGuide type="entra_id" />);
		const link = screen.getByRole("link", { name: new RegExp(messages.CONNECTOR_SETUP_GUIDE_LINK) });
		expect(link).toHaveAttribute("href", `${DOCS_BASE_URL}/latest/shield360/connectors/identity#microsoft-entra-id`);
		expect(link).toHaveAttribute("target", "_blank");
		expect(link).toHaveAttribute("rel", expect.stringContaining("noopener"));
		expect(screen.getByText(messages.CONNECTOR_SETUP_NEEDS_TITLE)).toBeInTheDocument();
		for (const need of messages.CONNECTOR_SETUP_NEEDS.entra_id) expect(screen.getByText(need)).toBeInTheDocument();
	});

	it("renders nothing for a type without a guide", () => {
		const { container } = render(<ConnectorSetupGuide type="not-a-connector" />);
		expect(container).toBeEmptyDOMElement();
	});

	it("links a field to the step that explains it, and nothing for an ordinary field", () => {
		const { rerender, container } = render(<ConnectorFieldHelpLink type="entra_id" fieldKey="includeIntune" />);
		expect(screen.getByRole("link")).toHaveAttribute(
			"href",
			`${DOCS_BASE_URL}/latest/shield360/connectors/identity#entra-id-intune-permission`
		);
		rerender(<ConnectorFieldHelpLink type="entra_id" fieldKey="syncHours" />);
		expect(container).toBeEmptyDOMElement();
	});
});

describe("the connector form", () => {
	it.each([
		["entra_id", availableIdentityTypeDescriptors(), "includeIntune", "identity#entra-id-intune-permission"],
		["aws_costs", availableSpendTypeDescriptors(), "accessKeyId", "spend#aws-iam-policy"],
	])("%s shows the setup link, the checklist and per-field help", (type, descriptors, fieldKey, fieldAnchor) => {
		render(
			<SourceFormDialog
				source={null}
				descriptors={descriptors as never}
				initialType={type}
				onClose={jest.fn()}
				onSaved={jest.fn()}
			/>
		);
		const guide = screen.getByTestId("connector-setup-guide");
		expect(within(guide).getByRole("link", { name: new RegExp(messages.CONNECTOR_SETUP_GUIDE_LINK) }).getAttribute("href")).toContain(
			"/latest/shield360/connectors/"
		);
		for (const need of messages.CONNECTOR_SETUP_NEEDS[type]) expect(within(guide).getByText(need)).toBeInTheDocument();
		expect(screen.getByTestId(`connector-field-help-${fieldKey}`)).toHaveAttribute(
			"href",
			`${DOCS_BASE_URL}/latest/shield360/connectors/${fieldAnchor}`
		);
	});
});

describe("the LangGraph connector form", () => {
	const langgraph = {
		type: "langgraph",
		displayName: "LangGraph",
		category: "memory",
		description: messages.MEMORY_CONNECTOR_LANGGRAPH_DESCRIPTION,
		configFields: [{ key: "url", label: "Endpoint URL", kind: "url", group: "connection", required: true }],
		authStyle: "api-key",
	};

	it("names the LangGraph connector, not a telemetry source", () => {
		render(
			<SourceFormDialog
				source={null}
				descriptors={[langgraph] as never}
				initialType="langgraph"
				onClose={jest.fn()}
				onSaved={jest.fn()}
			/>
		);
		expect(screen.getByRole("heading", { name: messages.DATA_SOURCE_ADD_LANGGRAPH })).toBeInTheDocument();
		expect(screen.queryByText(messages.DATA_SOURCE_ADD)).toBeNull();
		expect(screen.queryByText(messages.PROJECT_DATA_SOURCES_DESCRIPTION)).toBeNull();
		expect(screen.getByText(messages.DATA_SOURCE_ADD_LANGGRAPH_DESCRIPTION)).toBeInTheDocument();
		expect(screen.getByPlaceholderText(messages.DATA_SOURCE_NAME_PLACEHOLDER_LANGGRAPH)).toBeInTheDocument();
		expect(screen.queryByPlaceholderText("production-traces")).toBeNull();
	});
});
