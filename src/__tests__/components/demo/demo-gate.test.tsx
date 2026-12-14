/**
 * @jest-environment jsdom
 */
import { render, screen } from "@testing-library/react";
import { DemoProvider } from "@/components/(playground)/demo/demo-banner";
import DemoGate, { type DemoFeature } from "@/components/(playground)/demo/demo-gate";
import ChatFloatingButton, { ChatHeaderButton } from "@/components/(playground)/chat/chat-floating-button";
import * as en from "@/constants/messages/en";

jest.mock("next/navigation", () => ({
	usePathname: () => "/home",
	useRouter: () => ({ push: jest.fn() }),
}));

jest.mock("@/components/ui/tooltip", () => ({
	Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
	TooltipTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
	TooltipContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const demo = { signUpUrl: "https://example.com/sign-up" };

describe("DemoGate", () => {
	it("renders the page unchanged outside the demo", () => {
		render(
			<DemoProvider snapshot={null}>
				<DemoGate feature="fleetHub">
					<p>Collectors</p>
				</DemoGate>
			</DemoProvider>
		);
		expect(screen.getByText("Collectors")).toBeInTheDocument();
		expect(screen.queryByRole("status")).not.toBeInTheDocument();
	});

	const cases: Array<[DemoFeature, string, string]> = [
		["fleetHub", en.DEMO_FLEET_HUB_TITLE, en.DEMO_FLEET_HUB_BODY],
		["billing", en.DEMO_BILLING_TITLE, en.DEMO_BILLING_BODY],
		["team", en.DEMO_TEAM_TITLE, en.DEMO_TEAM_BODY],
		["rex", en.DEMO_REX_TITLE, en.DEMO_AI_DISABLED],
	];

	it.each(cases)("shows the %s demo notice instead of the page in the demo", (feature, title, body) => {
		const Page = jest.fn(() => <p>Live page</p>);
		render(
			<DemoProvider snapshot={demo}>
				<DemoGate feature={feature}>
					<Page />
				</DemoGate>
			</DemoProvider>
		);
		expect(screen.getByRole("heading", { name: title })).toBeInTheDocument();
		expect(screen.getByText(body)).toBeInTheDocument();
		// The page is never mounted, so it fetches nothing (Fleet Hub, Base316, Rex).
		expect(Page).not.toHaveBeenCalled();
		expect(screen.getByRole("link", { name: en.DEMO_BANNER_CTA })).toHaveAttribute("href", demo.signUpUrl);
		expect(screen.getByRole("link", { name: en.DEMO_UNAVAILABLE_HOME })).toHaveAttribute("href", "/home");
	});
});

describe("Rex entry points in the demo", () => {
	it("are shown outside the demo", () => {
		render(
			<DemoProvider snapshot={null}>
				<ChatHeaderButton />
				<ChatFloatingButton />
			</DemoProvider>
		);
		expect(screen.getByRole("link", { name: en.CHAT_ASK_OTTER })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Open Rex" })).toBeInTheDocument();
	});

	it("are hidden in the demo", () => {
		const { container } = render(
			<DemoProvider snapshot={demo}>
				<ChatHeaderButton />
				<ChatFloatingButton />
			</DemoProvider>
		);
		expect(container).toBeEmptyDOMElement();
	});
});
