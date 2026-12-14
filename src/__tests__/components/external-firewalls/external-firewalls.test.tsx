/** @jest-environment jsdom */
/**
 * SHIELD: Settings → Integrations → External firewalls.
 *
 *   - Problems are listed most severe first, in plain sentences with one fix.
 *   - Loading, empty, error (with retry) and read-only states are covered.
 */
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import ExternalFirewalls from "@/components/(playground)/settings/external-firewalls/external-firewalls";
import { EXTFW_EMPTY_TITLE, EXTFW_ISSUES, EXTFW_NO_PERMISSION, EXTFW_RETRY } from "@/constants/messages/en";
import { issuesFor, type ExternalFirewallView } from "@/lib/platform/external-firewalls/model";

jest.mock("@/utils/api", () => ({ getRequestHeaders: (h: Record<string, string>) => h }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

const view = (over: Partial<ExternalFirewallView>): ExternalFirewallView => ({
	id: "fw1",
	name: "Prod edge",
	provider: "cloudflare",
	config: { zoneId: "z" },
	hasSecret: true,
	externalId: null,
	environments: [{ id: "db", name: "production", projectId: "p", projectName: "Shop" }],
	enabled: true,
	status: "error",
	lastError: "auth_failed",
	lastErrorDetail: null,
	lastCheckedAt: null,
	lastSyncedAt: null,
	managed: { applied: 1, pending: 0, failed: 0 },
	unverified: false,
	...over,
});

function respond(body: unknown, status = 200) {
	(global as unknown as { fetch: jest.Mock }).fetch = jest.fn(async () => ({ ok: status < 400, status, json: async () => body }));
}

describe("ExternalFirewalls", () => {
	it("lists problems most severe first with the fix", async () => {
		const firewalls = [view({}), view({ id: "fw2", name: "Azure", provider: "azure_nsg", status: "unchecked", lastError: null, unverified: true })];
		respond({ firewalls, issues: issuesFor(firewalls), environments: [], canManage: true, awsPrincipalArn: null });
		render(<ExternalFirewalls />);
		await waitFor(() => expect(screen.getByText(EXTFW_ISSUES.auth_failed.text)).toBeTruthy());
		expect(screen.getByText(EXTFW_ISSUES.auth_failed.fix)).toBeTruthy();
		const texts = [EXTFW_ISSUES.auth_failed.text, EXTFW_ISSUES.never_tested.text, EXTFW_ISSUES.unverified.text].map((t) => screen.getByText(t));
		for (let i = 1; i < texts.length; i++) expect(texts[i - 1].compareDocumentPosition(texts[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it("shows the empty state, and says when the role is read only", async () => {
		respond({ firewalls: [], issues: [], environments: [], canManage: false, awsPrincipalArn: null });
		render(<ExternalFirewalls />);
		await waitFor(() => expect(screen.getByText(EXTFW_EMPTY_TITLE)).toBeTruthy());
		expect(screen.getAllByText(EXTFW_NO_PERMISSION).length).toBeGreaterThan(0);
	});

	it("shows a load error with a retry", async () => {
		respond({ err: "Your role does not allow this." }, 403);
		render(<ExternalFirewalls />);
		await waitFor(() => expect(screen.getByText("Your role does not allow this.")).toBeTruthy());
		respond({ firewalls: [], issues: [], environments: [], canManage: true, awsPrincipalArn: null });
		fireEvent.click(screen.getByText(EXTFW_RETRY));
		await waitFor(() => expect(screen.getByText(EXTFW_EMPTY_TITLE)).toBeTruthy());
	});
});
