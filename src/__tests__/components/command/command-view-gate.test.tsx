/** @jest-environment jsdom */
import { render, screen } from "@testing-library/react";
import CommandViewPage from "@/components/(playground)/command/command-view-page";

// SHIELD: Command — the page gate. The page sits behind the neutral
// feature-access hook for the command view: where it refuses, the page shows
// its header and the gate's answer, and sends no request at all. Past it, the
// page asks the server's own gate before reading (command-view-page.test.tsx).
// The server's permission check stays the authority (routes.test.ts, gate.test.ts).

const mockGate = { allow: false, seen: [] as string[] };
jest.mock("@/components/rbac/feature-access", () => ({
	__esModule: true,
	default: ({ access, children }: { access: string; children: React.ReactNode }) => {
		mockGate.seen.push(access);
		return mockGate.allow ? <>{children}</> : <p>gate refused</p>;
	},
}));
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }), usePathname: () => "/command" }));
jest.mock("next/link", () => ({
	__esModule: true,
	default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));
jest.mock("@/helpers/client/project", () => ({ openInProjectEnvironment: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("@/store", () => ({ useRootStore: (selector: (s: unknown) => unknown) => selector({ organisation: { current: { id: "org-1" } }, project: { current: { id: "p1" } } }) }));

const fetchMock = jest.fn(async () => ({ status: 200, ok: true, json: async () => ({ data: null }) }));

beforeEach(() => {
	jest.clearAllMocks();
	mockGate.seen = [];
	(global as unknown as { fetch: typeof fetchMock }).fetch = fetchMock;
});

describe("the command view page gate", () => {
	it("asks the neutral gate for the command view key, never a permission literal", () => {
		render(<CommandViewPage />);
		expect(mockGate.seen).toContain("command.read");
		expect(mockGate.seen.every((key) => !key.includes(":"))).toBe(true);
	});

	it("shows the header and the gate's answer, and sends nothing, where the gate refuses", () => {
		mockGate.allow = false;
		render(<CommandViewPage />);
		expect(screen.getByText("Command center")).toBeTruthy();
		expect(screen.getByText("gate refused")).toBeTruthy();
		expect(screen.queryByLabelText("Command center filters")).toBeNull();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("renders the page and starts reading where the gate allows and the server agrees", async () => {
		mockGate.allow = true;
		render(<CommandViewPage />);
		expect(await screen.findByLabelText("Command center filters")).toBeTruthy();
		const urls = (fetchMock.mock.calls as unknown as [string][]).map(([url]) => url);
		expect(urls[0]).toBe("/api/command/access");
		expect(urls.some((url) => url.startsWith("/api/command/overview"))).toBe(true);
	});
});
