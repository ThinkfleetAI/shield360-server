/**
 * @jest-environment node
 *
 * SHIELD: agents to apps — a gateway call may name the app it came from
 * (X-Shield360-App). The name is a label: bounded, app-shaped, recorded on the
 * call, and drawn on the live map as app -> agent. It grants nothing.
 */
const mockCreate = jest.fn(async (..._a: unknown[]) => ({ id: "ga_1" }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { gatewayAction: { create: (...a: unknown[]) => mockCreate(...a) } } }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { APP_HEADER, appOf, callContextFromHeaders } from "@/lib/platform/agent-authorization/enforce";
import { recordRefused, type ActionBase } from "@/lib/platform/agent-gateway/protect/ledger";
import { composeLiveMap, NO_LIVE_ACCESS, type LiveAccess, type LiveMapRaw } from "@/lib/security/live/shared";

const ALL: LiveAccess = { ...NO_LIVE_ACCESS, agents: true };

describe("the app a gateway call came from", () => {
	it("reads an app-shaped X-Shield360-App and nothing else", () => {
		expect(APP_HEADER).toBe("x-shield360-app");
		expect(callContextFromHeaders(new Headers({ "X-Shield360-App": " billing-api " })).app).toBe("billing-api");
		expect(callContextFromHeaders(new Headers({})).app).toBeNull();
		for (const bad of ["", "-starts-with-dash", "has space", "a".repeat(101), "<script>", "ünïcode"]) expect(appOf(bad)).toBeNull();
		expect(appOf("team/billing:v2")).toBe("team/billing:v2");
	});

	it("is recorded on the call", async () => {
		const base: ActionBase = {
			tenantId: "db_a",
			agentId: "ag_1",
			agentName: "billing-bot",
			sessionId: "s1",
			appName: "billing-api",
			tool: "crm.delete",
			resourceKind: "",
			resourceId: "",
			action: "delete",
			argsDigest: "",
			argsBytes: 0,
			mode: "enforced",
			policyVersion: "",
			decisionId: null,
			policyId: null,
		};
		await recordRefused(base, "denied", ["authz:no_grant"]);
		expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ appName: "billing-api", agentId: "ag_1" }) }));
		await recordRefused({ ...base, appName: undefined }, "denied", ["authz:no_grant"]);
		expect(mockCreate.mock.calls[1][0]).toEqual(expect.objectContaining({ data: expect.objectContaining({ appName: "" }) }));
	});

	it("links the app to the agent on the live map, and keeps the agent under that app's filter", () => {
		const raw: LiveMapRaw = {
			at: "2026-11-20T12:00:00.000Z",
			windowMs: 300_000,
			edge: [],
			rasp: [],
			agents: [
				{ agentId: "ag_1", agentName: "billing-bot", tool: "crm.delete", calls: 10, denied: 4, failed: 0, waiting: 0, app: "billing-api" },
				{ agentId: "ag_2", agentName: "loose-bot", tool: "crm.read", calls: 2, denied: 0, failed: 0, waiting: 0 },
			],
			active: [],
			killed: [],
			setup: { edge: false, rasp: false, gateway: true },
		};
		const filters = { group: "network" as const, app: null, actor: null, threatsOnly: false };
		const view = composeLiveMap({ raw, filters, access: ALL, cachedSeconds: 8 });
		expect(view.edges.some((e) => e.from === "app:billing-api" && e.to === "agent:ag_1")).toBe(true);
		expect(view.edges.some((e) => e.to === "agent:ag_2" && e.from.startsWith("app:"))).toBe(false);
		expect(view.apps).toContain("billing-api");
		const byApp = composeLiveMap({ raw, filters: { ...filters, app: "billing-api" }, access: ALL, cachedSeconds: 8 });
		expect(byApp.nodes.some((n) => n.id === "agent:ag_1")).toBe(true);
		expect(byApp.nodes.some((n) => n.id === "agent:ag_2")).toBe(false);
		// A viewer who may not see agents sees neither the agent nor the app it named.
		const hidden = composeLiveMap({ raw, filters, access: NO_LIVE_ACCESS, cachedSeconds: 8 });
		expect(hidden.nodes.some((n) => n.kind === "agent" || n.id === "app:billing-api")).toBe(false);
	});
});
