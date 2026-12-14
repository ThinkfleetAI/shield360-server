/**
 * @jest-environment jsdom
 *
 * SHIELD: security consolidation — Security → Vulnerabilities: Dependencies
 * and OS packages are Known CVEs in two scopes, Code is the code scans and,
 * found at runtime, passive IAST; each behind its old page's gate.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import getMessage from "@/constants/messages";

const replace = jest.fn();
let search = "";
jest.mock("next/navigation", () => ({ useRouter: () => ({ replace }), usePathname: () => "/security/vulnerabilities", useSearchParams: () => new URLSearchParams(search) }));
jest.mock("@/components/rbac/feature-access", () => ({
	__esModule: true,
	default: ({ access, children }: { access: string; children: React.ReactNode }) => <div data-testid={`gate-${access}`}>{children}</div>,
}));
jest.mock("@/components/(playground)/filter", () => ({ __esModule: true, default: () => <div data-testid="filter" /> }));
jest.mock("@/components/(playground)/security/known-cves/known-cves", () => ({ __esModule: true, default: ({ scope }: { scope?: string }) => <div data-testid="known-cves">{scope}</div> }));
jest.mock("@/components/(playground)/security/code/code-security", () => ({ __esModule: true, default: () => <div data-testid="code-security" /> }));
jest.mock("@/components/(playground)/compliance/rasp-vulnerabilities", () => ({ __esModule: true, default: () => <div data-testid="rasp-vulnerabilities" /> }));

import VulnerabilitiesPage from "@/app/(playground)/security/vulnerabilities/page";

const m = getMessage();

beforeEach(() => {
	replace.mockClear();
	search = "";
});

describe("the Vulnerabilities screen", () => {
	it("opens on Dependencies: known CVEs in the apps' packages, behind the Known CVEs gate", () => {
		render(<VulnerabilitiesPage />);
		expect(screen.getByRole("heading", { name: m.VULN_PAGE_TITLE })).toBeInTheDocument();
		expect(screen.getByRole("tab", { name: m.VULN_TAB_LABELS.dependencies })).toHaveAttribute("aria-selected", "true");
		expect(screen.getByTestId("gate-compliance.dataprotection.view")).toContainElement(screen.getByTestId("known-cves"));
		expect(screen.getByTestId("known-cves")).toHaveTextContent("dependencies");
		expect(screen.getByText(m.VULN_TAB_PURPOSE.dependencies)).toBeInTheDocument();
	});

	it("shows OS packages as the other Known CVEs scope", () => {
		search = "tab=os";
		render(<VulnerabilitiesPage />);
		expect(screen.getByTestId("known-cves")).toHaveTextContent("os");
	});

	it("shows code scans behind ai_security.read, and passive IAST behind its own gate with the time filter", () => {
		search = "tab=code&scan=scan_1";
		render(<VulnerabilitiesPage />);
		expect(screen.getByTestId("gate-ai_security.read")).toContainElement(screen.getByTestId("code-security"));
		expect(screen.queryByTestId("rasp-vulnerabilities")).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: m.VULN_CODE_VIEW_LABELS.runtime }));
		expect(replace).toHaveBeenLastCalledWith("/security/vulnerabilities?tab=code&view=runtime", { scroll: false });
	});

	it("opens passive IAST from its address", () => {
		search = "tab=code&view=runtime&fingerprint=fp1";
		render(<VulnerabilitiesPage />);
		expect(screen.getByTestId("gate-compliance.dataprotection.view")).toContainElement(screen.getByTestId("rasp-vulnerabilities"));
		expect(screen.getByTestId("filter")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: m.VULN_CODE_VIEW_LABELS.runtime })).toHaveAttribute("aria-pressed", "true");
	});

	it("moves between tabs by address, dropping the record a link opened", () => {
		search = "tab=code&scan=scan_1";
		render(<VulnerabilitiesPage />);
		fireEvent.click(screen.getByRole("tab", { name: m.VULN_TAB_LABELS.os }));
		expect(replace).toHaveBeenLastCalledWith("/security/vulnerabilities?tab=os", { scroll: false });
		fireEvent.click(screen.getByRole("tab", { name: m.VULN_TAB_LABELS.dependencies }));
		expect(replace).toHaveBeenLastCalledWith("/security/vulnerabilities", { scroll: false });
	});
});
