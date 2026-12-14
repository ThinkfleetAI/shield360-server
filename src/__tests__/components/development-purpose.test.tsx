/** @jest-environment jsdom */
import { render, screen } from "@testing-library/react";
import PromptHubHeader from "@/components/(playground)/prompt-hub/header";
import ContextHeader from "@/components/(playground)/context/header";
import * as en from "@/constants/messages/en";

// SHIELD: page standard — a Development list page says what it is for; a
// page that passes its own title (a prompt, a context) has its own subject.

jest.mock("next/link", () => ({ __esModule: true, default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));
jest.mock("@/store", () => ({ useRootStore: (selector: (s: unknown) => unknown) => selector({}) }));
jest.mock("@/selectors/database-config", () => ({ getPingStatus: () => "success" }));
jest.mock("@/components/(playground)/prompt-hub/usage", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/(playground)/nav-eyebrow", () => ({ __esModule: true, default: ({ fallback }: { fallback?: string }) => <span>{fallback}</span> }));

describe("purpose lines", () => {
	it("show on the list page", () => {
		render(<PromptHubHeader />);
		expect(screen.getByText(en.PROMPT_HUB_PURPOSE)).toBeTruthy();
	});

	it("give way to a page's own subject", () => {
		render(<ContextHeader title="Support handbook" />);
		expect(screen.getByText("Support handbook")).toBeTruthy();
		expect(screen.queryByText(en.CONTEXT_PURPOSE)).toBeNull();
	});
});
