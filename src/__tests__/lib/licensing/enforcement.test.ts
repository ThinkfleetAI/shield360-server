/**
 * @jest-environment node
 */

// SHIELD: licensing — read-only admin. withAudit refuses changes only when the
// licence says read-only, only for mutations, and never on the exempt routes;
// enrolment is refused the same way; nothing changes where no licence is required.

const create = jest.fn();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		auditEvent: { create: (...a: unknown[]) => create(...a) },
		organisationUser: { findFirst: jest.fn(async () => ({ organisationId: "org-1" })) },
		databaseConfig: { findUnique: jest.fn(async () => null) },
	},
}));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => ({ id: "u1", email: "ana@acme.test" })) }));
jest.mock("@/lib/platform/api-keys", () => ({ getAPIKeyInfo: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/status", () => ({
	licenseRequired: jest.fn(() => true),
	licenseAllowsChange: jest.fn(async () => ({ allowed: false, reason: "read_only" })),
}));
jest.mock("@/lib/platform/collector/enrollment", () => ({
	...jest.requireActual("@/lib/platform/collector/enrollment"),
	enrollCollector: jest.fn(async () => ({ ok: true, collectorId: "dev-1", token: "tok" })),
}));

import { withAudit } from "@/lib/audit/route";
import { exemptFromLicense, LICENSE_READ_ONLY_CODE, refuseWhenLicenseReadOnly } from "@/lib/licensing/enforcement";
import { licenseAllowsChange, licenseRequired } from "@/lib/licensing/status";
import { enrollCollector, INSTALL_KEY_PREFIX } from "@/lib/platform/collector/enrollment";
import { POST as ENROLL } from "@/app/api/collector/enroll/route";
import getMessage from "@/constants/messages";

const required = licenseRequired as jest.Mock;
const allows = licenseAllowsChange as jest.Mock;
const ok = () => jest.fn(async () => new Response("{}", { status: 200 }));
const call = (handler: jest.Mock, path: string, method: string) =>
	withAudit(handler)(new Request(`http://x${path}`, { method }), { params: {} });

beforeEach(() => {
	jest.clearAllMocks();
	create.mockResolvedValue({});
	required.mockReturnValue(true);
	allows.mockResolvedValue({ allowed: false, reason: "read_only" });
});

describe("withAudit when the license is read-only", () => {
	it.each(["POST", "PUT", "PATCH", "DELETE"])("refuses %s on a settings route with 403 license_read_only", async (method) => {
		const handler = ok();
		const res = await call(handler, "/api/collector/policy", method);
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ err: getMessage().LICENSE_READ_ONLY_REFUSED, code: LICENSE_READ_ONLY_CODE });
		expect(handler).not.toHaveBeenCalled();
	});

	it("records the refusal in the audit log as denied", async () => {
		await call(ok(), "/api/integrations/siem", "POST");
		expect(create).toHaveBeenCalledWith(
			expect.objectContaining({ data: expect.objectContaining({ outcome: "denied", status: 403, action: "integrations.siem.create" }) })
		);
	});

	it.each(["GET", "HEAD", "OPTIONS"])("lets %s through: reading data carries on", async (method) => {
		const handler = ok();
		expect((await call(handler, "/api/collector/policy", method)).status).toBe(200);
		expect(handler).toHaveBeenCalled();
		expect(allows).not.toHaveBeenCalled();
	});

	it.each([
		["/api/license", "PUT"],
		["/api/license", "DELETE"],
		["/api/auth/callback/sso", "POST"],
		["/api/user/profile", "PUT"],
		["/api/organisation/current/o2", "POST"],
		["/api/organisation/closure", "POST"],
		["/api/compliance/legal-holds", "POST"],
		["/api/compliance/legal-holds/h1/release", "POST"],
		["/api/alerting/events/e1/acknowledge", "POST"],
		["/api/ingest/otlp/v1/traces", "POST"],
		["/api/collector/device/events", "POST"],
		["/api/collector/device/otlp/v1/logs", "POST"],
		["/api/collector/enroll", "POST"],
		["/api/guard/events", "POST"],
		["/api/extension/download/shield360-extension.crx", "POST"],
		["/api/api-key/k1", "DELETE"],
		["/api/collector/install-keys/ik1", "DELETE"],
		["/api/collector/devices/d1", "DELETE"],
	])("does not block the exempt route %s %s", async (path, method) => {
		const handler = ok();
		expect((await call(handler, path, method)).status).toBe(200);
		expect(handler).toHaveBeenCalled();
	});

	it.each([
		["/api/api-key", "POST"],
		["/api/collector/install-keys", "POST"],
		["/api/collector/devices/d1", "PUT"],
		["/api/ingest/pipeline", "PUT"],
		["/api/licenses-evil", "POST"],
		["/api/guardrails", "POST"],
		["/api/organisation/roles", "POST"],
	])("still blocks the look-alike or non-exempt route %s %s", async (path, method) => {
		const handler = ok();
		expect((await call(handler, path, method)).status).toBe(403);
		expect(handler).not.toHaveBeenCalled();
	});
});

describe("withAudit when changes are allowed", () => {
	it("runs the handler while the license allows changes", async () => {
		allows.mockResolvedValue({ allowed: true });
		const handler = ok();
		expect((await call(handler, "/api/collector/policy", "PUT")).status).toBe(200);
		expect(handler).toHaveBeenCalled();
	});

	it("never asks the license where none is required (SaaS)", async () => {
		required.mockReturnValue(false);
		const handler = ok();
		expect((await call(handler, "/api/collector/policy", "PUT")).status).toBe(200);
		expect(allows).not.toHaveBeenCalled();
	});

	it("fails open when the license cannot be evaluated", async () => {
		allows.mockRejectedValue(new Error("postgres down"));
		const handler = ok();
		expect((await call(handler, "/api/collector/policy", "PUT")).status).toBe(200);
	});
});

describe("refuseWhenLicenseReadOnly", () => {
	it("ignores a request without a usable URL", async () => {
		expect(await refuseWhenLicenseReadOnly({ url: "::", method: "POST" } as unknown as Request)).toBeNull();
	});

	it("exempts revocation only for DELETE", () => {
		expect(exemptFromLicense("/api/api-key/k1", "DELETE")).toBe(true);
		expect(exemptFromLicense("/api/api-key/k1", "PUT")).toBe(false);
		expect(exemptFromLicense("/api/api-key/k1/extra", "DELETE")).toBe(false);
	});
});

describe("POST /api/collector/enroll", () => {
	const enrol = () =>
		ENROLL(
			new Request("http://x/api/collector/enroll", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ installKey: `${INSTALL_KEY_PREFIX}k`, hostname: "mac-1" }),
			})
		);

	it("refuses a new enrollment while read-only, with a message the CLI and extension show", async () => {
		const res = await enrol();
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ err: getMessage().LICENSE_ENROLL_READ_ONLY, code: LICENSE_READ_ONLY_CODE });
		expect(enrollCollector).not.toHaveBeenCalled();
	});

	it("enrolls while the license allows changes", async () => {
		allows.mockResolvedValue({ allowed: true });
		expect((await enrol()).status).toBe(200);
		expect(enrollCollector).toHaveBeenCalled();
	});

	it("enrolls where no license is required", async () => {
		required.mockReturnValue(false);
		expect((await enrol()).status).toBe(200);
		expect(allows).not.toHaveBeenCalled();
	});

	it("still answers malformed input with 400 before looking at the license", async () => {
		const res = await ENROLL(new Request("http://x/api/collector/enroll", { method: "POST", body: "{" }));
		expect(res.status).toBe(400);
		expect(allows).not.toHaveBeenCalled();
	});
});
