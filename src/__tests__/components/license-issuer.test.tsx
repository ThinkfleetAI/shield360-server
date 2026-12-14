/**
 * @jest-environment jsdom
 *
 * SHIELD: licensing — Settings → Super admin → Customer licences: loading,
 * forbidden, failed, empty and "signing key not configured" states; the list
 * never shows a licence string; issuing shows it once with Copy and Download;
 * revoking asks for a reason in a confirmation dialog.
 */

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import LicenseIssuer, { issueBody, licenseFileName } from "@/components/(playground)/settings/super-admin/license-issuer";
import * as m from "@/constants/messages/en";
import type { IssuedLicenseView } from "@/lib/licensing/issued-types";

type Reply = { status: number; body: unknown };
let routes: Record<string, Reply | ((init?: RequestInit) => Reply)> = {};
const calls: { url: string; init?: RequestInit }[] = [];

const license = (overrides: Partial<IssuedLicenseView> = {}): IssuedLicenseView => ({
	id: "c1",
	licenseId: "lic_0123456789abcdef",
	kind: "base",
	customerName: "Acme Corp",
	customerId: "acme-001",
	seats: 250,
	collectors: null,
	users: null,
	apps: null,
	companyWide: null,
	trial: false,
	modules: [{ id: "finance", seats: 50 }],
	features: ["sso"],
	notBefore: "2026-10-15T00:00:00.000Z",
	expiresAt: "2027-09-30T23:59:59.000Z",
	graceDays: 30,
	deploymentId: null,
	kid: "2026-09",
	note: null,
	issuedByUserId: "u-admin",
	issuedBy: "ops@shield360.test",
	createdAt: "2026-10-15T12:00:00.000Z",
	revokedAt: null,
	revokeReason: null,
	status: "active",
	...overrides,
});

const ready = (licenses: IssuedLicenseView[], signing: Record<string, unknown> = { configured: true, kid: "2026-09" }): Reply => ({
	status: 200,
	body: { data: { licenses, signing } },
});

beforeEach(() => {
	calls.length = 0;
	jest.clearAllMocks();
	routes = { "GET /api/admin/licenses": ready([license()]) };
	global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
		calls.push({ url: String(url), init });
		const entry = routes[`${init?.method || "GET"} ${String(url)}`];
		const reply = typeof entry === "function" ? entry(init) : entry || { status: 404, body: {} };
		return { ok: reply.status < 400, status: reply.status, json: async () => reply.body } as Response;
	}) as unknown as typeof fetch;
});

describe("states", () => {
	it("shows loading, then the list without any license string", async () => {
		render(<LicenseIssuer />);
		expect(screen.getByText(m.ALERTS_LOADING)).toBeTruthy();
		expect(await screen.findByText("Acme Corp")).toBeTruthy();
		expect(screen.getByText("Finance (50 monitored people)")).toBeTruthy();
		expect(screen.getByText(m.LICENSE_ISSUER_STATUS_LABEL("active"))).toBeTruthy();
		expect(screen.getByText("ops@shield360.test")).toBeTruthy();
		expect(screen.getByText(m.LICENSE_ISSUER_KEY_READY("2026-09"))).toBeTruthy();
		expect(screen.getByText(m.LICENSE_ISSUER_REVOCATION_NOTE)).toBeTruthy();
		expect(document.body.textContent).not.toContain("S360L1.");
	});

	it("shows forbidden for someone who is not a platform administrator", async () => {
		routes["GET /api/admin/licenses"] = { status: 403, body: { err: m.LICENSE_ISSUER_PLATFORM_ADMIN_ONLY } };
		render(<LicenseIssuer />);
		expect(await screen.findByText(m.LICENSE_ISSUER_PLATFORM_ADMIN_ONLY)).toBeTruthy();
		expect(screen.queryByText(m.LICENSE_ISSUER_NEW)).toBeNull();
	});

	it("shows a failure with a retry", async () => {
		routes["GET /api/admin/licenses"] = { status: 500, body: { err: m.LICENSE_ISSUER_LOAD_FAILED } };
		render(<LicenseIssuer />);
		expect(await screen.findByText(m.LICENSE_ISSUER_LOAD_FAILED)).toBeTruthy();
		routes["GET /api/admin/licenses"] = ready([]);
		fireEvent.click(screen.getByText(m.ALERTS_RETRY));
		expect(await screen.findByText(m.LICENSE_ISSUER_EMPTY)).toBeTruthy();
	});

	it("shows the empty state with the issue button", async () => {
		routes["GET /api/admin/licenses"] = ready([]);
		render(<LicenseIssuer />);
		expect(await screen.findByText(m.LICENSE_ISSUER_EMPTY)).toBeTruthy();
		expect((screen.getByText(m.LICENSE_ISSUER_NEW).closest("button") as HTMLButtonElement).disabled).toBe(false);
	});

	it("says when no signing key is configured, and cannot issue", async () => {
		routes["GET /api/admin/licenses"] = ready([], { configured: false, kid: "2026-09", problem: "not_configured" });
		render(<LicenseIssuer />);
		expect(await screen.findByText(m.LICENSE_ISSUER_KEY_TITLE)).toBeTruthy();
		expect(screen.getByText(m.LICENSE_ISSUER_KEY_PROBLEM("not_configured"))).toBeTruthy();
		expect((screen.getByText(m.LICENSE_ISSUER_NEW).closest("button") as HTMLButtonElement).disabled).toBe(true);
	});
});

describe("issuing", () => {
	it("sends the form and shows the license once with Copy and Download", async () => {
		routes["GET /api/admin/licenses"] = ready([]);
		routes["POST /api/admin/licenses"] = { status: 201, body: { data: { license: license({ id: "c2" }), token: "S360L1.payload.signature" } } };
		render(<LicenseIssuer />);
		fireEvent.click(await screen.findByText(m.LICENSE_ISSUER_NEW));
		fireEvent.change(screen.getByLabelText(m.LICENSE_ISSUER_FORM_CUSTOMER), { target: { value: "Acme Corp" } });
		fireEvent.change(screen.getByLabelText(m.LICENSE_ISSUER_FORM_SEATS, { exact: false, selector: "input[min='1']:not([aria-label])" }), { target: { value: "250" } });
		fireEvent.change(screen.getByLabelText(m.LICENSE_ISSUER_FORM_EXPIRES, { exact: false, selector: "input[type='date']:not([aria-label])" }), { target: { value: "2027-09-30" } });
		fireEvent.click(screen.getByLabelText(m.MODULE_NAME("finance")));
		fireEvent.change(screen.getByLabelText(`${m.MODULE_NAME("finance")} ${m.LICENSE_ISSUER_FORM_MODULE_SEATS}`), { target: { value: "50" } });
		fireEvent.click(screen.getByText(m.LICENSE_ISSUER_FORM_SUBMIT));

		expect(await screen.findByText(m.LICENSE_ISSUER_ISSUED_TITLE)).toBeTruthy();
		expect((screen.getByLabelText(m.LICENSE_ISSUER_TOKEN_LABEL) as HTMLTextAreaElement).value).toBe("S360L1.payload.signature");
		expect(screen.getByText(m.LICENSE_ISSUER_COPY)).toBeTruthy();
		expect(screen.getByText(m.LICENSE_ISSUER_DOWNLOAD)).toBeTruthy();
		const sent = JSON.parse(String(calls.find((c) => c.init?.method === "POST")?.init?.body));
		expect(sent).toMatchObject({ kind: "base", customerName: "Acme Corp", seats: 250, expiresAt: "2027-09-30", modules: [{ id: "finance", seats: 50 }] });
	});

	it("shows the server's validation message", async () => {
		routes["GET /api/admin/licenses"] = ready([]);
		routes["POST /api/admin/licenses"] = { status: 400, body: { err: m.LICENSE_ISSUER_INVALID_DATES } };
		render(<LicenseIssuer />);
		fireEvent.click(await screen.findByText(m.LICENSE_ISSUER_NEW));
		fireEvent.submit(screen.getByText(m.LICENSE_ISSUER_FORM_SUBMIT).closest("form") as HTMLFormElement);
		expect(await screen.findByText(m.LICENSE_ISSUER_INVALID_DATES)).toBeTruthy();
	});
});

describe("revoking", () => {
	it("asks for a reason and marks the license revoked", async () => {
		routes["POST /api/admin/licenses/c1/revoke"] = { status: 200, body: { data: license({ status: "revoked", revokeReason: "Refunded" }) } };
		render(<LicenseIssuer />);
		fireEvent.click(await screen.findByLabelText(`${m.LICENSE_ISSUER_REVOKE} Acme Corp`));
		const confirm = (await screen.findByText(m.LICENSE_ISSUER_REVOKE_CONFIRM)).closest("button") as HTMLButtonElement;
		expect(confirm.disabled).toBe(true);
		expect(screen.getByText(m.LICENSE_ISSUER_REVOKE_HELP)).toBeTruthy();
		fireEvent.change(screen.getByLabelText(m.LICENSE_ISSUER_REVOKE_REASON), { target: { value: "Refunded" } });
		fireEvent.click(confirm);
		await waitFor(() => expect(screen.getByText(m.LICENSE_ISSUER_STATUS_LABEL("revoked"))).toBeTruthy());
		expect(JSON.parse(String(calls.find((c) => c.url.endsWith("/revoke"))?.init?.body))).toEqual({ reason: "Refunded" });
	});
});

describe("helpers", () => {
	it("names the file after the customer and the day", () => {
		expect(licenseFileName({ customerName: "Acme Corp, Inc.", kind: "base", createdAt: "2026-10-15T12:00:00.000Z" })).toBe("acme-corp-inc-2026-10-15.lic");
		expect(licenseFileName({ customerName: "Acme", kind: "addon", createdAt: "2026-10-15T12:00:00.000Z" })).toBe("acme-addon-2026-10-15.lic");
	});

	it("leaves blank fields out of the request", () => {
		const modules = {
			developer: { checked: false, seats: "", endsAt: "" },
			observability: { checked: false, seats: "", endsAt: "" },
			finance: { checked: true, seats: "", endsAt: "2027-01-31" },
			compliance: { checked: false, seats: "9", endsAt: "" },
			security: { checked: false, seats: "", endsAt: "" },
		};
		expect(
			issueBody({ kind: "addon", customerName: "Acme", customerId: " acme ", seats: "", modules, features: "sso, proxy,", expiresAt: "2027-09-30", notBefore: "", graceDays: "", deploymentId: "", note: "" })
		).toEqual({ kind: "addon", customerName: "Acme", customerId: "acme", modules: [{ id: "finance", expiresAt: "2027-01-31" }], features: ["sso", "proxy"], expiresAt: "2027-09-30" });
	});

	// SHIELD: the Trial preset issues a base licence with the trial marker and no modules.
	it("sends a trial as a base license marked trial, without modules", () => {
		const modules = {
			developer: { checked: true, seats: "", endsAt: "" },
			observability: { checked: false, seats: "", endsAt: "" },
			finance: { checked: false, seats: "", endsAt: "" },
			compliance: { checked: false, seats: "", endsAt: "" },
			security: { checked: false, seats: "", endsAt: "" },
		};
		expect(
			issueBody({ kind: "trial", customerName: "Pilot", customerId: "", seats: "1000", collectors: "", modules, features: "", expiresAt: "2026-11-14", notBefore: "", graceDays: "7", deploymentId: "", note: "" })
		).toEqual({ kind: "base", trial: true, customerName: "Pilot", seats: 1000, features: [], expiresAt: "2026-11-14", graceDays: 7 });
		expect(licenseFileName({ customerName: "Pilot", kind: "base", trial: true, createdAt: "2026-10-15T12:00:00.000Z" })).toBe("pilot-trial-2026-10-15.lic");
	});
});

describe("trial preset", () => {
	it("fills a 30-day end and 7 days' grace, hides the module choice, sends the marker, and marks trials in the list", async () => {
		routes["GET /api/admin/licenses"] = ready([license({ trial: true, modules: null })]);
		routes["POST /api/admin/licenses"] = { status: 201, body: { data: { license: license({ id: "c3", trial: true, modules: null }), token: "S360L1.payload.signature" } } };
		render(<LicenseIssuer />);
		expect(await screen.findByText(m.LICENSE_ISSUER_KIND_TRIAL)).toBeTruthy();
		fireEvent.click(screen.getByText(m.LICENSE_ISSUER_NEW));
		fireEvent.click(screen.getByLabelText(m.LICENSE_ISSUER_FORM_KIND_TRIAL));
		expect(screen.getByText(m.LICENSE_ISSUER_FORM_TRIAL_MODULES)).toBeTruthy();
		expect(screen.queryByText(m.LICENSE_ISSUER_FORM_MODULES, { selector: "legend" })).toBeNull();
		const expiry = screen.getByLabelText(m.LICENSE_ISSUER_FORM_EXPIRES, { exact: false, selector: "input[type='date']:not([aria-label])" }) as HTMLInputElement;
		expect(expiry.value).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		expect(Date.parse(expiry.value) - Date.now()).toBeGreaterThan(28 * 86_400_000);
		expect(expiry.max > expiry.value).toBe(true);
		expect((screen.getByLabelText(m.LICENSE_ISSUER_FORM_GRACE, { exact: false }) as HTMLInputElement).value).toBe("7");
		fireEvent.change(screen.getByLabelText(m.LICENSE_ISSUER_FORM_CUSTOMER), { target: { value: "Pilot Co" } });
		fireEvent.change(screen.getByLabelText(m.LICENSE_ISSUER_FORM_SEATS, { exact: false, selector: "input[min='1']:not([aria-label])" }), { target: { value: "1000" } });
		fireEvent.click(screen.getByText(m.LICENSE_ISSUER_FORM_SUBMIT));
		expect(await screen.findByText(m.LICENSE_ISSUER_ISSUED_TITLE)).toBeTruthy();
		const sent = JSON.parse(String(calls.find((c) => c.init?.method === "POST")?.init?.body));
		expect(sent).toMatchObject({ kind: "base", trial: true, customerName: "Pilot Co", seats: 1000, graceDays: 7 });
		expect(sent).not.toHaveProperty("modules");
	});
});
