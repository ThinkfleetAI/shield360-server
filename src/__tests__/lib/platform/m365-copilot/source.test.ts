/**
 * @jest-environment node
 *
 * SHIELD: the Microsoft 365 Copilot connector's reads, against recorded
 * Graph and Management Activity API responses (fixtures/m365-copilot). No
 * live calls: every request goes through a router that answers from the
 * fixtures and records what was asked.
 */
jest.mock("@/lib/platform/agent-gateway/http", () => ({ gatewayFetch: jest.fn() }));

import { gatewayFetch } from "@/lib/platform/agent-gateway/http";
import graph from "../../../fixtures/m365-copilot/graph.json";
import audit from "../../../fixtures/m365-copilot/audit.json";
import {
	activityFromReport,
	auditWindows,
	fetchM365Copilot,
	interactionFromAudit,
	interactionFromExport,
	parseCsv,
} from "@/lib/platform/m365-copilot/source";
import { retryDelayMs } from "@/lib/platform/m365-copilot/graph";
import { appForClass, appForHost } from "@/lib/platform/m365-copilot/constants";

const fetchMock = gatewayFetch as jest.Mock;
const creds = { tenantId: "contoso.example", clientId: "00000000-0000-4000-8000-0000000000aa", clientSecret: "s" };
const NOW = new Date("2026-10-14T12:00:00Z");
const window = { start: new Date("2026-10-01T00:00:00Z"), end: new Date("2026-10-03T00:00:00Z") };
const net = { allowHttp: false, allowPrivateNetwork: false, sleep: jest.fn(async () => undefined), now: NOW };

type Reply = { status?: number; body: unknown; headers?: Record<string, string> };
const reply = ({ status = 200, body, headers = {} }: Reply) => ({
	status,
	headers: new Headers(headers),
	body: Buffer.from(typeof body === "string" ? body : JSON.stringify(body)),
	truncated: false,
});

/** Answers each request from the first route whose pattern matches its URL. */
function route(routes: [RegExp, Reply | ((url: string, init: RequestInit) => Reply)][]) {
	fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
		for (const [pattern, answer] of routes) if (pattern.test(url)) return reply(typeof answer === "function" ? answer(url, init) : answer);
		throw new Error(`Unexpected request ${url}`);
	});
}

const asked = () => fetchMock.mock.calls.map(([url]) => String(url));

const BASE: [RegExp, Reply][] = [
	[/login\.microsoftonline\.com\/contoso\.example\/oauth2\/v2\.0\/token/, { body: { access_token: "token" } }],
	[/\/v1\.0\/subscribedSkus/, { body: graph.subscribedSkus }],
	[/skiptoken=page2/, { body: graph.usersPage2 }],
	[/\/v1\.0\/users\?\$filter=/, { body: graph.usersPage1 }],
	[/getMicrosoft365CopilotUsageUserDetail/, { body: graph.usageReport }],
];

beforeEach(() => {
	fetchMock.mockReset();
	net.sleep.mockClear();
});

describe("licenses, seats and costs", () => {
	it("reads only Copilot SKUs, one seat per license holder at the $30 list price, and costs the unassigned licenses", async () => {
		route(BASE);
		const result = await fetchM365Copilot(creds, { usageReports: true, auditEvents: false, interactionHistory: false, interactionContent: false }, window, net);
		expect(result.licences).toEqual([{ skuId: "639dec6b-bb19-468b-871c-c5c441c4b0cb", partNumber: "Microsoft_365_Copilot", name: "Microsoft 365 Copilot", purchased: 5, assigned: 3 }]);
		expect(result.seats.map((s) => [s.user, s.monthlyCost, s.lastActiveAt])).toEqual([
			["ada.lovelace@contoso.example", 30, "2026-10-11T00:00:00.000Z"],
			["grace.hopper@contoso.example", 30, "2026-07-01T00:00:00.000Z"],
			["sam_partner.example#ext#@contoso.example", 30, null],
		]);
		expect(result.users.find((u) => u.upn.includes("#ext#"))?.guest).toBe(true);
		const unassigned = result.costs.filter((c) => c.item === "unassigned licences");
		expect(unassigned).toHaveLength(2);
		expect(unassigned[0]).toMatchObject({ quantity: 2, unit: "licences", product: "Microsoft 365 Copilot" });
		expect(unassigned[0].amount).toBeCloseTo((2 * 30) / 31, 6);
		// The licence filter asks for the Copilot SKU by id.
		expect(decodeURIComponent(asked().find((u) => u.includes("$filter="))!)).toContain("assignedLicenses/any(x:x/skuId eq 639dec6b-bb19-468b-871c-c5c441c4b0cb)");
		expect(result.failures).toEqual([]);
	});

	it("uses the connector's own seat price when set", async () => {
		route(BASE);
		const result = await fetchM365Copilot(creds, { usageReports: true, auditEvents: false, interactionHistory: false, interactionContent: false }, window, { ...net, seatPrice: 25.5 });
		expect(new Set(result.seats.map((s) => s.monthlyCost))).toEqual(new Set([25.5]));
	});

	it("turns the usage report into one row per app used", async () => {
		route(BASE);
		const result = await fetchM365Copilot(creds, { usageReports: true, auditEvents: false, interactionHistory: false, interactionContent: false }, window, net);
		expect(result.activity.filter((a) => a.upn === "ada.lovelace@contoso.example").map((a) => [a.app, a.lastActivity])).toEqual([
			["word", "2026-10-10"],
			["outlook", "2026-10-02"],
			["teams", "2026-10-09"],
			["chat", "2026-10-11"],
		]);
		expect(result.activityRead).toBe(true);
	});

	it("fails without a token, naming sign-in", async () => {
		route([[/oauth2/, { status: 401, body: { error: "invalid_client", error_description: "AADSTS7000215: Invalid client secret provided." } }]]);
		await expect(fetchM365Copilot(creds, { usageReports: true, auditEvents: false, interactionHistory: false, interactionContent: false }, window, net)).rejects.toThrow(/Microsoft sign-in failed \(HTTP 401\): AADSTS7000215/);
	});
});

describe("concealed names", () => {
	it("notes that activity cannot be tied to people", async () => {
		route([...BASE.filter(([p]) => !String(p).includes("Usage")), [/getMicrosoft365CopilotUsageUserDetail/, { body: graph.usageReportConcealed }]]);
		const result = await fetchM365Copilot(creds, { usageReports: true, auditEvents: false, interactionHistory: false, interactionContent: false }, window, net);
		expect(result.concealed).toBe(true);
		expect(result.activity[0]).toMatchObject({ concealed: true, displayName: "", app: "word" });
		expect(result.notes.join(" ")).toMatch(/conceals names/);
	});
});

describe("CSV report", () => {
	it("reads the v1.0 CSV report's headers as the JSON fields", () => {
		const rows = parseCsv(
			'﻿Report Refresh Date,User Principal Name,Display Name,Last Activity Date,Word Copilot Last Activity Date,Copilot Chat Last Activity Date\r\n2026-10-12,ada@contoso.example,"Lovelace, Ada",2026-10-11,2026-10-10,\r\n'
		);
		const parsed = activityFromReport(rows[0]);
		expect(parsed).toMatchObject({ upn: "ada@contoso.example", displayName: "Lovelace, Ada", lastActivity: "2026-10-11" });
		expect(parsed.rows.map((r) => r.app)).toEqual(["word"]);
	});
});

describe("throttling", () => {
	it("waits for Retry-After on a 429 and retries", async () => {
		let throttled = false;
		route([
			...BASE.filter(([p]) => !String(p).includes("subscribedSkus")),
			[
				/subscribedSkus/,
				() => {
					if (!throttled) {
						throttled = true;
						return { status: 429, body: { error: { code: "TooManyRequests" } }, headers: { "Retry-After": "7" } };
					}
					return { body: graph.subscribedSkus };
				},
			],
		]);
		const result = await fetchM365Copilot(creds, { usageReports: false, auditEvents: false, interactionHistory: false, interactionContent: false }, window, net);
		expect(result.licences).toHaveLength(1);
		expect(net.sleep).toHaveBeenCalledWith(7000);
	});

	it("gives up after the retries with a throttling message", async () => {
		route([...BASE.filter(([p]) => !String(p).includes("subscribedSkus")), [/subscribedSkus/, { status: 429, body: "", headers: { "Retry-After": "1" } }]]);
		await expect(fetchM365Copilot(creds, { usageReports: false, auditEvents: false, interactionHistory: false, interactionContent: false }, window, { ...net, retries: 2 })).rejects.toThrow(/throttling/);
		expect(net.sleep).toHaveBeenCalledTimes(2);
	});

	it("backs off exponentially without Retry-After, and caps a long wait", () => {
		expect(retryDelayMs(new Headers(), 0)).toBe(1000);
		expect(retryDelayMs(new Headers(), 3)).toBe(8000);
		expect(retryDelayMs(new Headers({ "Retry-After": "3600" }), 0)).toBe(60_000);
	});

	it("fails an optional part on its own, keeping its watermark and the seats", async () => {
		route([...BASE.filter(([p]) => !String(p).includes("Usage")), [/getMicrosoft365CopilotUsageUserDetail/, { status: 403, body: { error: { code: "Forbidden", message: "Missing role Reports.Read.All" } } }]]);
		const result = await fetchM365Copilot(creds, { usageReports: true, auditEvents: false, interactionHistory: false, interactionContent: false }, window, { ...net, watermarks: { auditUntil: "2026-10-13T00:00:00.000Z" } });
		expect(result.seats).toHaveLength(3);
		expect(result.failures).toEqual([expect.stringMatching(/^usage report: .*Reports\.Read\.All/)]);
		expect(result.activityRead).toBe(false);
		expect(result.watermarks.auditUntil).toBe("2026-10-13T00:00:00.000Z");
	});
});

describe("audit records", () => {
	const AUDIT: [RegExp, Reply][] = [
		[/oauth2\/v2\.0\/token/, { body: { access_token: "token" } }],
		[/subscriptions\/list/, { body: audit.subscriptionsList }],
		[/subscriptions\/content/, { body: audit.contentPage1 }],
		[/feed\/audit\/blob1/, { body: audit.blob1 }],
	];

	it("reads CopilotInteraction records only, metadata only, from the watermark on", async () => {
		route([...BASE, ...AUDIT]);
		const result = await fetchM365Copilot(creds, { usageReports: true, auditEvents: true, interactionHistory: false, interactionContent: false }, window, {
			...net,
			watermarks: { auditUntil: "2026-10-13T00:00:00.000Z" },
		});
		expect(result.interactions).toHaveLength(2);
		const [word, chat] = result.interactions;
		expect(word).toMatchObject({ source: "audit", app: "word", prompts: 1, responses: 1, resources: 1, sensitivityLabels: ["f41ab342-8706-4188-bd11-ebb85995028c"], policyHits: 0, content: "" });
		expect(chat).toMatchObject({ app: "chat", jailbreak: true, xpia: true, webSearch: true, policyHits: 1, models: ["OpenAI/gpt-5"] });
		// Nothing the schema marks personal is kept: no file names, site URLs or context ids.
		const kept = JSON.stringify(result.interactions);
		for (const secret of ["Board pack", "sharepoint.com", "Pricing.xlsx", "Block confidential"]) expect(kept).not.toContain(secret);
		// Asked from the watermark, in 24-hour windows, and moved to now.
		const listings = asked().filter((u) => u.includes("subscriptions/content"));
		expect(listings[0]).toContain("startTime=2026-10-13T00:00:00&endTime=2026-10-14T00:00:00");
		expect(listings).toHaveLength(2);
		expect(result.watermarks.auditUntil).toBe(NOW.toISOString());
	});

	it("starts the Audit.General subscription when it is off", async () => {
		route([
			...BASE,
			[/oauth2\/v2\.0\/token/, { body: { access_token: "token" } }],
			[/subscriptions\/list/, { body: [] }],
			[/subscriptions\/start\?contentType=Audit\.General/, { body: { contentType: "Audit.General", status: "enabled" } }],
			[/subscriptions\/content/, { body: [] }],
		]);
		const result = await fetchM365Copilot(creds, { usageReports: false, auditEvents: true, interactionHistory: false, interactionContent: false }, window, net);
		expect(asked().some((u) => u.includes("subscriptions/start"))).toBe(true);
		expect(result.notes.join(" ")).toMatch(/12 hours/);
	});

	it("never asks for content older than seven days", () => {
		const windows = auditWindows(new Date("2026-10-07T13:00:00Z"), NOW);
		expect(windows[0].start.toISOString()).toBe("2026-10-07T13:00:00.000Z");
		expect(windows.every((w) => w.end.getTime() - w.start.getTime() <= 24 * 3_600_000)).toBe(true);
		expect(windows[windows.length - 1].end).toEqual(NOW);
	});

	it("follows NextPageUri", async () => {
		let page = 0;
		route([
			...BASE,
			[/oauth2\/v2\.0\/token/, { body: { access_token: "token" } }],
			[/subscriptions\/list/, { body: audit.subscriptionsList }],
			[/nextpage/, { body: [] }],
			[/subscriptions\/content/, () => (page++ === 0 ? { body: [], headers: { NextPageUri: "https://manage.office.com/api/v1.0/t/activity/feed/subscriptions/content?nextpage=1" } } : { body: [] })],
		]);
		await fetchM365Copilot(creds, { usageReports: false, auditEvents: true, interactionHistory: false, interactionContent: false }, window, { ...net, watermarks: { auditUntil: "2026-10-14T00:00:00.000Z" } });
		expect(asked().some((u) => u.includes("nextpage=1"))).toBe(true);
	});

	it("ignores records that are not Copilot interactions", () => {
		expect(interactionFromAudit(audit.blob1[2] as never)).toBeNull();
	});
});

describe("interaction history", () => {
	const EXPORT: [RegExp, Reply][] = [
		[/copilot\/users\/11111111-1111-4111-8111-111111111111\/interactionHistory/, { body: graph.interactionsAda }],
		[/copilot\/users\/[0-9a-f-]+\/interactionHistory/, { body: { value: [] } }],
	];

	it("keeps metadata only unless content is opted in", async () => {
		route([...EXPORT, ...BASE]);
		const result = await fetchM365Copilot(creds, { usageReports: false, auditEvents: false, interactionHistory: true, interactionContent: false }, window, net);
		expect(result.interactions.map((i) => [i.app, i.interactionType, i.content])).toEqual([
			["word", "userPrompt", ""],
			["word", "aiResponse", ""],
		]);
		const url = decodeURIComponent(asked().find((u) => u.includes("getAllEnterpriseInteractions"))!);
		expect(url).toMatch(/createdDateTime gt .* and createdDateTime lt 2026-10-14T12:00:00.000Z/);
		expect(result.watermarks.exportUntil).toBe(NOW.toISOString());
		// Without the report, a seat's last use comes from its interactions.
		expect(result.seats.find((s) => s.user.startsWith("ada"))?.lastActiveAt).toBe("2026-10-13T00:00:00.000Z");
	});

	it("keeps the text, stripped of markup, when opted in", () => {
		const row = interactionFromExport(graph.interactionsAda.value[1] as never, "ada.lovelace@contoso.example", true);
		expect(row?.content).toBe("The board pack covers revenue .");
	});
});

describe("apps", () => {
	it("maps audit hosts and interaction classes to apps", () => {
		expect([appForHost("WordOnCanvas"), appForHost("BizChat"), appForHost("Teams"), appForHost("OutlookSidepane"), appForHost("Whiteboard")]).toEqual(["word", "chat", "teams", "outlook", "other"]);
		expect([appForClass("IPM.SkypeTeams.Message.Copilot.Excel"), appForClass("IPM.SkypeTeams.Message.Copilot.BizChat")]).toEqual(["excel", "chat"]);
	});
});
