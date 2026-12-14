/**
 * @jest-environment jsdom
 */
// SHIELD: setup guides — the catalog page: stage filter, app name, links to
// create a key, and the OpenTelemetry language picker.

jest.mock("@/store", () => ({ useRootStore: (selector: (s: unknown) => unknown) => selector({ project: { currentEnvironment: "production" } }) }));
jest.mock("next/link", () => ({
	__esModule: true,
	default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
		<a href={href} {...rest}>
			{children}
		</a>
	),
}));
jest.mock("@/components/(playground)/feature-page-header", () => ({ __esModule: true, default: ({ title }: { title: string }) => <h1>{title}</h1> }));
jest.mock("@/components/common/code-block", () => ({ __esModule: true, default: ({ code }: { code: string }) => <pre data-testid="snippet">{code}</pre> }));

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import SetupGuides from "@/components/(playground)/setup-guides/setup-guides";
import * as m from "@/constants/messages/en";
import { SETUP_GUIDES, guidesFor } from "@/lib/platform/connect/setup-guides";

afterEach(cleanup);

const cards = () => screen.getAllByRole("article");
const snippets = () => screen.getAllByTestId("snippet").map((n) => n.textContent).join("\n");

it("lists every guide, with this deployment's address in the snippets", () => {
	render(<SetupGuides />);
	expect(cards()).toHaveLength(SETUP_GUIDES.length);
	expect(snippets()).toContain(`${window.location.origin}/api/ingest/otlp`);
	expect(screen.getByRole("link", { name: m.SETUP_GUIDES_KEY_CREATE })).toHaveAttribute("href", "/settings/api-keys");
	expect(screen.getByRole("link", { name: m.SETUP_GUIDES_KEY_GUIDED })).toHaveAttribute("href", "/setup?tab=connect");
});

it("filters by stage", () => {
	render(<SetupGuides />);
	fireEvent.click(screen.getByRole("button", { name: m.SETUP_GUIDES_STAGES.ci }));
	expect(cards()).toHaveLength(guidesFor("ci").length);
	expect(screen.getByRole("button", { name: m.SETUP_GUIDES_STAGES.ci })).toHaveAttribute("aria-pressed", "true");
	fireEvent.click(screen.getByRole("button", { name: m.SETUP_GUIDES_STAGE_ALL }));
	expect(cards()).toHaveLength(SETUP_GUIDES.length);
});

it("uses the app name typed, and falls back for an invalid one", () => {
	render(<SetupGuides />);
	fireEvent.change(screen.getByLabelText(m.SETUP_GUIDES_APP_LABEL), { target: { value: "orders-api" } });
	expect(snippets()).toContain("OTEL_SERVICE_NAME=orders-api");
	fireEvent.change(screen.getByLabelText(m.SETUP_GUIDES_APP_LABEL), { target: { value: "!!" } });
	expect(snippets()).toContain("OTEL_SERVICE_NAME=my-app");
});

it("switches the OpenTelemetry language recipe", () => {
	render(<SetupGuides />);
	const otel = screen.getByTestId("setup-guide-otel");
	expect(within(otel).getAllByTestId("snippet").map((n) => n.textContent).join("\n")).toContain("-javaagent:");
	fireEvent.click(within(otel).getByRole("button", { name: m.SETUP_GUIDES_OTEL_LANGUAGES.ruby }));
	expect(within(otel).getAllByTestId("snippet").map((n) => n.textContent).join("\n")).toContain("OpenTelemetry::SDK.configure");
});

it("shows a link, not commands, for serverless guides, opening the docs in a new tab", () => {
	render(<SetupGuides />);
	const lambda = screen.getByTestId("setup-guide-aws-lambda");
	expect(within(lambda).queryByTestId("snippet")).toBeNull();
	expect(within(lambda).getByText(m.SETUP_GUIDES_SERVERLESS_HINT)).toBeInTheDocument();
	const link = within(lambda).getByRole("link", { name: m.SETUP_GUIDES_OPEN_DOCS });
	expect(link).toHaveAttribute("href", "https://docs.shield360.ai/latest/sdk/aws-lambda");
	expect(link).toHaveAttribute("rel", "noopener noreferrer");
});

// SHIELD: one-command Kubernetes install.
describe("the Kubernetes builder", () => {
	it("rebuilds the command from what is picked", () => {
		const { fireEvent, render, screen, within } = jest.requireActual("@testing-library/react");
		const { default: KubernetesBuilder } = jest.requireActual("@/components/(playground)/setup-guides/kubernetes-builder");
		const msg = jest.requireActual("@/constants/messages").default();
		render(<KubernetesBuilder url="https://app.shield360.ai" environment="production" />);
		const builder = screen.getByTestId("kubernetes-builder");
		expect(within(builder).getByText(/systemLogs.node.kubeletStats=true/)).toBeTruthy();
		fireEvent.click(screen.getByRole("switch", { name: msg.K8S_BUILDER_METRICS }));
		expect(within(builder).queryByText(/kubeletStats/)).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: msg.K8S_BUILDER_ADD_NAMESPACE }));
		fireEvent.change(screen.getByLabelText(msg.K8S_BUILDER_NAMESPACE), { target: { value: "orders" } });
		expect(within(builder).getByText(/injectNamespaces.orders=nodejs/)).toBeTruthy();
	});
});

// SHIELD: one-line server install.
describe("the server builder", () => {
	it("switches to the Windows command and adds host metrics by default", () => {
		const { fireEvent, render, screen, within } = jest.requireActual("@testing-library/react");
		const { default: ServerBuilder } = jest.requireActual("@/components/(playground)/setup-guides/server-builder");
		const msg = jest.requireActual("@/constants/messages").default();
		render(<ServerBuilder url="https://app.shield360.ai" />);
		const builder = screen.getByTestId("server-builder");
		expect(within(builder).getByText(/--preserve-env=SHIELD360_API_KEY sh -s -- --host-metrics/)).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: msg.SERVER_BUILDER_OS_LABELS.windows }));
		expect(within(builder).getByText(/install-server.ps1 \| iex/)).toBeTruthy();
	});
});
