/** @jest-environment jsdom */
/**
 * SHIELD: block everywhere — the dialog sends safe defaults (block, this
 * environment, the whole site, one hour, never widened), shows each target's
 * honest outcome with its reason and fix, and offers undo; every project is
 * disabled without the organization-level permission.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import BlockDialog from "@/components/(playground)/security/block-everywhere/block-dialog";
import { BLOCK_REASON, BLOCK_SCOPE_ORGANIZATION, BLOCK_SUBMIT, BLOCK_UNDO } from "@/constants/messages/en";

jest.mock("@/utils/api", () => ({ getRequestHeaders: (h: Record<string, string>) => h }));

const scope = { current: { databaseConfigId: "db1", name: "production", projectName: "Shop" }, currentProjectId: "p1", environments: [{ id: "db1", name: "production", projectId: "p1", projectName: "Shop" }], canBlockOrganization: false };
const block = {
	id: "b1",
	actor: { kind: "ip", value: "203.0.113.7" },
	action: "block",
	paths: [],
	scope: "environment",
	origin: "manual",
	reason: null,
	expiresAt: new Date(Date.now() + 3600_000).toISOString(),
	createdAt: new Date().toISOString(),
	undoneAt: null,
	expired: false,
	summary: { applied: 1, pending: 0, failed: 1, not_supported: 0, removed: 0 },
	targets: [
		{ id: "t2", layer: "external_firewall", databaseConfigId: null, environmentName: null, projectName: null, targetName: "Prod WAF", status: "failed", reason: "forbidden", detail: "AccessDenied", retryable: true, widened: false, updatedAt: "" },
		{ id: "t1", layer: "edge", databaseConfigId: "db1", environmentName: "production", projectName: "Shop", targetName: "Shield360 Edge", status: "applied", reason: null, detail: null, retryable: false, widened: false, updatedAt: "" },
	],
};

it("sends safe defaults and shows each target's outcome", async () => {
	const fetchMock = jest.fn(async (url: string, init?: RequestInit) => ({
		ok: true,
		status: 200,
		json: async () => (url === "/api/blocks/scope" ? scope : (fetchMock as any).lastBody = { block, sent: init?.body }),
	}));
	(global as any).fetch = fetchMock;
	render(<BlockDialog open onClose={() => undefined} initialActor={{ kind: "ip", value: "203.0.113.7" }} />);
	await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/blocks/scope", expect.anything()));
	expect((screen.getByLabelText(BLOCK_SCOPE_ORGANIZATION) as HTMLInputElement).disabled).toBe(true);
	fireEvent.click(screen.getByRole("button", { name: BLOCK_SUBMIT("block") }));
	await waitFor(() => expect(screen.getByText("Prod WAF")).toBeTruthy());
	const sent = JSON.parse(String(fetchMock.mock.calls.find((c) => c[0] === "/api/blocks")![1]!.body));
	expect(sent).toEqual({ actor: { kind: "ip", value: "203.0.113.7" }, action: "block", paths: [], scope: { kind: "environment" }, ttlMinutes: 60, widenPaths: false, reason: null });
	expect(screen.getByText(new RegExp(BLOCK_REASON.forbidden.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))).toBeTruthy();
	expect(screen.getByText(BLOCK_UNDO)).toBeTruthy();
});
