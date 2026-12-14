/**
 * @jest-environment jsdom
 *
 * SHIELD: email connectors — Settings → Email safety → Mail connectors: the
 * exact permissions listed before anything is granted, health in plain
 * sentences, read-only without collector.manage, quarantine offered only with
 * the organization's opt-in, loading and error states, and a connect that
 * goes to Microsoft's consent page.
 */
import * as React from "react";

const mockView: { data: unknown; loading: boolean; error: string | null } = { data: null, loading: false, error: null };
const mockReload = jest.fn();
const mockSend = jest.fn();
jest.mock("@/components/(playground)/security/automation/api", () => ({
	useJson: () => ({ ...mockView, denied: false, reload: mockReload }),
	sendJson: (...a: unknown[]) => mockSend(...a),
}));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import EmailConnectors, { navigation } from "@/components/(playground)/settings/email-safety/email-connectors";
import * as m from "@/constants/messages/en";
import { GOOGLE_SCOPES, MICROSOFT_PERMISSIONS } from "@/lib/security/email-safety/connectors/types";

const offer = (over: Record<string, unknown> = {}) => ({
	connectors: [],
	canManage: true,
	quarantineAllowed: false,
	available: { microsoftShared: true, googleShared: true, googlePush: true },
	google: { clientId: "1122334455", readScopes: GOOGLE_SCOPES.read, writeScopes: GOOGLE_SCOPES.write },
	microsoft: { readPermissions: MICROSOFT_PERMISSIONS.read, writePermissions: MICROSOFT_PERMISSIONS.write },
	...over,
});
const connector = (over: Record<string, unknown> = {}) => ({ id: "c1", provider: "microsoft", status: "connected", mode: "monitor", tenant: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", writeAccess: false, credentials: "shared", health: [], mailboxes: 42, databaseConfigId: "db_a", lastSyncAt: null, lastNotificationAt: null, createdAt: new Date().toISOString(), ...over });

beforeEach(() => {
	mockView.data = null;
	mockView.loading = false;
	mockView.error = null;
	mockSend.mockReset();
	mockReload.mockReset();
});

it("loading and error states", () => {
	mockView.loading = true;
	const { container, rerender } = render(<EmailConnectors />);
	expect(container.querySelector(".animate-pulse")).toBeTruthy();
	mockView.loading = false;
	mockView.error = m.ECN_LOAD_FAILED;
	rerender(<EmailConnectors />);
	fireEvent.click(screen.getByText(m.ECN_RETRY));
	expect(mockReload).toHaveBeenCalled();
});

it("lists the exact Microsoft permissions before connecting, and goes to the consent page", async () => {
	mockView.data = offer();
	const assign = jest.fn();
	navigation.to = assign;
	render(<EmailConnectors />);
	fireEvent.click(screen.getByText(m.ECN_CONNECT_MICROSOFT));
	for (const p of ["Mail.Read", "Mail.ReadWrite"]) expect(screen.getByText(p)).toBeTruthy();
	expect(screen.getAllByText("User.ReadBasic.All")).toHaveLength(2);
	// Quarantine is not offered without the organization's opt-in.
	expect((screen.getByRole("option", { name: m.ECN_MODES.quarantine.label }) as HTMLOptionElement).disabled).toBe(true);
	mockSend.mockResolvedValue({ ok: true, body: { consentUrl: "https://login.microsoftonline.com/organizations/v2.0/adminconsent?x" } });
	fireEvent.click(screen.getByText(m.ECN_CONNECT));
	await waitFor(() => expect(assign).toHaveBeenCalledWith("https://login.microsoftonline.com/organizations/v2.0/adminconsent?x"));
	expect(mockSend).toHaveBeenCalledWith("POST", "/api/security/email-safety/connectors", { provider: "microsoft", mode: "monitor" });
});

it("shows Google's client id and scopes to authorize", () => {
	mockView.data = offer();
	render(<EmailConnectors />);
	fireEvent.click(screen.getByText(m.ECN_CONNECT_GOOGLE));
	expect(screen.getByText(m.ECN_GOOGLE_STEPS("1122334455"))).toBeTruthy();
	expect(screen.getByText(GOOGLE_SCOPES.read.join(","))).toBeTruthy();
	expect(screen.getByText(GOOGLE_SCOPES.write.join(","))).toBeTruthy();
});

it("says each health problem in a plain sentence, with its count", () => {
	mockView.data = offer({ connectors: [connector({ status: "needs_attention", health: [{ code: "consent_revoked", at: "" }, { code: "subscription_expired", at: "", mailboxes: 3 }, { code: "rate_limited", at: "" }] })] });
	render(<EmailConnectors />);
	expect(screen.getByText(m.ECN_HEALTH.consent_revoked())).toBeTruthy();
	expect(screen.getByText(m.ECN_HEALTH.subscription_expired(3))).toBeTruthy();
	expect(screen.getByText(m.ECN_HEALTH.rate_limited())).toBeTruthy();
	expect(screen.getByText(m.ECN_RECONNECT)).toBeTruthy();
	expect(screen.getByText(m.ECN_MAILBOXES(42))).toBeTruthy();
});

it("read-only without collector.manage: no connect, sync or disconnect, and the mode is fixed", () => {
	mockView.data = offer({ canManage: false, connectors: [connector()] });
	render(<EmailConnectors />);
	expect(screen.getByText(m.ECN_READ_ONLY)).toBeTruthy();
	expect(screen.queryByText(m.ECN_CONNECT_GOOGLE)).toBeNull();
	expect(screen.queryByText(m.ECN_SYNC)).toBeNull();
	expect(screen.queryByText(m.ECN_DISCONNECT)).toBeNull();
	expect((screen.getByLabelText(m.ECN_MODE_LABEL) as HTMLSelectElement).disabled).toBe(true);
});
