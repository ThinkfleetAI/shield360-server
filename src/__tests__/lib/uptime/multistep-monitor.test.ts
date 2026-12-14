/**
 * @jest-environment node
 *
 * SHIELD: multi-step synthetics — a multi-step monitor end to end: its
 * secrets are stored encrypted and only their names come back; a reference to
 * a secret it does not hold is refused; the worker runs its steps, records
 * each step's outcome (no bodies, no values), raises uptime.down naming the
 * failing step, and resolves it on recovery.
 */
const { createAlertsDb } = require("../../fixtures/alerts-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({ currentPrincipal: jest.fn(), allows: jest.fn(() => true) }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: async () => undefined }));
jest.mock("@/lib/base316/fair-use", () => ({ fairUseLimits: async () => null }));

import { checkMonitor, resetUptimeWorker } from "@/lib/uptime/worker";
import { createMonitor, listMonitors, monitorDetail, updateMonitor } from "@/lib/uptime/store";
import { resetAlertEmitMemo } from "@/lib/alerts/emit";
import type { AlertScope } from "@/lib/alerts/scope";
import type { StepRequestFn } from "@/lib/uptime/multistep";

const ORG = "org_a";
const NOW = new Date("2026-11-18T12:00:00Z");
const at = (m: number) => new Date(NOW.getTime() + m * 60_000);
const SECRET = "sk_live_DO_NOT_LEAK_42";
const lookup = async () => [{ address: "93.184.216.34" }];
const scope = (): AlertScope => ({ organisationId: ORG, projectId: "proj_a", databaseConfigId: "cfg", userId: "u1", email: "a@example.test", canManage: true });

let db: any;
beforeEach(() => {
	process.env.SHIELD360_VAULT_ENCRYPTION_KEY = "test-key-for-multistep-monitors";
	db = mockHolder.db = createAlertsDb();
	db.project.rows.push({ id: "proj_a", organisationId: ORG, name: "Shop" });
	resetUptimeWorker();
	resetAlertEmitMemo();
});

const body = {
	name: "Checkout API",
	service: "checkout",
	kind: "multistep",
	failAfter: 1,
	steps: [
		{ name: "Login", method: "POST", url: "https://api.example.com/login", headers: [{ name: "Authorization", value: "Bearer {{secret.API_KEY}}" }], body: "{}", extract: [{ name: "token", from: "json", path: "$.token" }] },
		{ name: "Cart", url: "https://api.example.com/cart", headers: [{ name: "X-Token", value: "{{token}}" }], assert: [{ type: "json", path: "$.items", op: "exists" }] },
	],
	secrets: { API_KEY: SECRET },
};

it("stores secrets encrypted and returns only their names", async () => {
	const view = await createMonitor(scope(), body, NOW);
	expect(view).toMatchObject({ kind: "multistep", url: "https://api.example.com/login", secretNames: ["API_KEY"] });
	expect(view.steps).toHaveLength(2);
	expect(JSON.stringify(view)).not.toContain(SECRET);
	const row = db.uptimeMonitor.rows[0];
	expect(row.secretsEncrypted).toMatch(/^enc:v1:/);
	expect(row.secretsEncrypted).not.toContain(SECRET);
	expect(JSON.stringify(await listMonitors(scope(), NOW))).not.toContain(SECRET);
});

it("refuses a step that uses a secret the monitor does not hold", async () => {
	await expect(createMonitor(scope(), { ...body, secrets: {} }, NOW)).rejects.toMatchObject({ status: 400 });
	const view = await createMonitor(scope(), body, NOW);
	// Removing the secret the steps still use is refused too.
	await expect(updateMonitor(scope(), view.id, { secrets: { API_KEY: null } }, NOW)).rejects.toMatchObject({ status: 400 });
	// A new value replaces it; the name stays.
	const next = await updateMonitor(scope(), view.id, { secrets: { API_KEY: "rotated-value-1" } }, NOW);
	expect(next.secretNames).toEqual(["API_KEY"]);
});

it("runs the steps, records each one, and alerts naming the failing step", async () => {
	const view = await createMonitor(scope(), body, NOW);
	const sent: Record<string, string>[] = [];
	const failing: StepRequestFn = async (url, o) => {
		sent.push(o.headers);
		return url.pathname === "/login" ? { status: 200, headers: {}, location: null, body: JSON.stringify({ token: "tok-1" }), certValidTo: null } : { status: 200, headers: {}, location: null, body: "{}", certValidTo: null };
	};
	const result = await checkMonitor(db.uptimeMonitor.rows[0], NOW, { lookup, stepRequest: failing });
	expect(result).toMatchObject({ ok: false, error: "assertion", failedStep: 1 });
	expect(sent[0].Authorization).toBe(`Bearer ${SECRET}`);
	expect(sent[1]["X-Token"]).toBe("tok-1");
	const check = db.uptimeCheck.rows[0];
	expect(check.steps).toHaveLength(2);
	expect(JSON.stringify(check)).not.toContain(SECRET);
	expect(JSON.stringify(check)).not.toContain("tok-1");
	expect(db.uptimeMonitor.rows[0]).toMatchObject({ status: "down" });
	expect(db.uptimeMonitor.rows[0].lastError).toMatch(/step 2 \(Cart\)/);
	const alert = db.alertEvent.rows.find((a: any) => a.kind === "uptime.down");
	expect(alert.body).toMatch(/step 2 \(Cart\)/);
	expect(JSON.stringify(alert)).not.toContain(SECRET);

	const detail = await monitorDetail(scope(), view.id, "24h", at(1));
	expect(detail.recent[0].steps?.map((s) => s.ok)).toEqual([true, false]);

	const passing: StepRequestFn = async () => ({ status: 200, headers: {}, location: null, body: JSON.stringify({ token: "t", items: [] }), certValidTo: null });
	await checkMonitor(db.uptimeMonitor.rows[0], at(5), { lookup, stepRequest: passing });
	expect(db.uptimeMonitor.rows[0]).toMatchObject({ status: "up", lastError: null });
	expect(db.alertEvent.rows.find((a: any) => a.kind === "uptime.down").status).toBe("resolved");
});
