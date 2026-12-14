/**
 * @jest-environment node
 */
jest.mock("@/lib/platform/agent-gateway/http", () => {
	const actual = jest.requireActual("@/lib/platform/agent-gateway/http");
	return { ...actual, gatewayFetch: jest.fn() };
});

import { gatewayFetch } from "@/lib/platform/agent-gateway/http";
import {
	auditEventOf,
	breakdownsOf,
	copilotScope,
	nextLink,
	parseReport,
	readAuditEvents,
	readDailyReport,
	seatActivityOf,
	userDayOf,
	type CopilotClient,
} from "@/lib/platform/copilot/github";

const fetchMock = gatewayFetch as jest.Mock;
const respond = (status: number, body: unknown, headers: Record<string, string> = {}) => ({
	status,
	headers: new Headers(headers),
	body: Buffer.from(typeof body === "string" ? body : JSON.stringify(body)),
	truncated: false,
});

const client: CopilotClient = { base: "https://api.github.com", token: "test-token-value", scope: { kind: "organization", owner: "acme" }, network: {} };

const USER = {
	day: "2026-10-10",
	user_login: "octo",
	user_id: 7,
	user_initiated_interaction_count: 12,
	code_generation_activity_count: 40,
	code_acceptance_activity_count: 10,
	loc_suggested_to_add_sum: 300,
	loc_added_sum: 90,
	used_agent: true,
	used_chat: true,
	used_cli: false,
	used_copilot_cloud_agent: true,
	totals_by_cli: { session_count: 2, request_count: 5, token_usage: { prompt_tokens_sum: 1000, output_tokens_sum: 200 } },
	totals_by_ide: [{ ide: "vscode", code_generation_activity_count: 30, last_known_ide_version: { ide_version: "1.105" } }],
	totals_by_language_model: [{ language: "go", model: "gpt-5", code_generation_activity_count: 4 }],
	totals_by_feature: [{ feature: "agent_edit", user_initiated_interaction_count: 6 }],
};

beforeEach(() => fetchMock.mockReset());

describe("GitHub Copilot usage reports", () => {
	it("maps a users-1-day record to counts, surfaces and CLI tokens", () => {
		const u = userDayOf(USER, "2026-10-11")!;
		expect(u).toMatchObject({
			day: "2026-10-10",
			user_login: "octo",
			user_id: "7",
			user_initiated_interaction_count: 12,
			code_acceptance_activity_count: 10,
			used_agent: 1,
			used_cli: 0,
			used_cloud_agent: 1,
			cli_prompt_tokens: 1000,
			cli_output_tokens: 200,
		});
		expect(userDayOf({ day: "2026-10-10" }, "2026-10-10")).toBeNull();
	});

	it("splits a record by editor, feature, language and model", () => {
		const rows = breakdownsOf(USER, "2026-10-10", "octo");
		expect(rows.map((r) => r.dimension).sort()).toEqual(["feature", "ide", "language_model"]);
		expect(rows.find((r) => r.dimension === "ide")).toMatchObject({ ide: "vscode", code_generation_activity_count: 30 });
		expect(rows.find((r) => r.dimension === "language_model")).toMatchObject({ language: "go", model: "gpt-5" });
	});

	it("parses NDJSON and skips malformed lines", () => {
		expect(parseReport('{"a":1}\nnot json\n\n{"b":2}\n')).toEqual([{ a: 1 }, { b: 2 }]);
		expect(parseReport('[{"a":1}]')).toEqual([{ a: 1 }]);
		expect(parseReport("")).toEqual([]);
	});

	it("downloads the signed report links without the token", async () => {
		fetchMock
			.mockResolvedValueOnce(respond(200, { download_links: ["https://reports.example.net/r1?sig=x"], report_day: "2026-10-10" }))
			.mockResolvedValueOnce(respond(200, `${JSON.stringify(USER)}\n`));
		const records = await readDailyReport(client, "users-1-day", "2026-10-10");
		expect(records).toHaveLength(1);
		const [apiUrl, apiInit] = fetchMock.mock.calls[0];
		expect(apiUrl).toBe("https://api.github.com/orgs/acme/copilot/metrics/reports/users-1-day?day=2026-10-10");
		expect(apiInit.headers.Authorization).toBe("Bearer test-token-value");
		const [, downloadInit] = fetchMock.mock.calls[1];
		expect(JSON.stringify(downloadInit)).not.toContain("test-token-value");
		expect(downloadInit.headers).toBeUndefined();
	});

	it("reads no report as empty, and an access error with the status but not the token", async () => {
		fetchMock.mockResolvedValueOnce(respond(204, ""));
		await expect(readDailyReport(client, "users-1-day", "2026-10-10")).resolves.toEqual([]);
		fetchMock.mockResolvedValueOnce(respond(403, { message: "Resource not accessible" }));
		await expect(readDailyReport(client, "users-1-day", "2026-10-10")).rejects.toThrow(/HTTP 403/);
	});

	it("skips download links that are not https", async () => {
		fetchMock.mockResolvedValueOnce(respond(200, { download_links: ["http://169.254.169.254/latest"] }));
		await expect(readDailyReport(client, "users-1-day", "2026-10-10")).resolves.toEqual([]);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("reads an enterprise's reports when an enterprise is set, and validates slugs", () => {
		expect(copilotScope("acme", "acme-ent")).toEqual({ kind: "enterprise", owner: "acme-ent" });
		expect(copilotScope("acme", "")).toEqual({ kind: "organization", owner: "acme" });
		expect(() => copilotScope("acme", "../x")).toThrow();
		expect(() => copilotScope("a/b", "")).toThrow();
	});
});

describe("GitHub Copilot seats and audit log", () => {
	it("keeps a seat's activity and editor", () => {
		expect(
			seatActivityOf({
				assignee: { login: "octo" },
				plan_type: "business",
				last_activity_at: "2026-10-10T10:00:00Z",
				last_activity_editor: "vscode/1.105.0/copilot-chat/0.32.0",
				pending_cancellation_date: "2026-11-01",
				assigning_team: { slug: "eng" },
			})
		).toMatchObject({ user_login: "octo", last_activity_editor: "vscode/1.105.0/copilot-chat/0.32.0", pending_cancellation_date: "2026-11-01", assigning_team: "eng" });
		expect(seatActivityOf({ assignee: null })).toBeNull();
	});

	it("keeps who did what to whom and drops everything else", () => {
		const e = auditEventOf({
			"@timestamp": 1760000000000,
			_document_id: "doc1",
			action: "copilot.cfb_seat_assignment_created",
			actor: "admin",
			user: "octo",
			actor_ip: "203.0.113.9",
			user_agent: "curl",
			hashed_token: "abc",
		})!;
		expect(e).toEqual({
			event_id: "doc1",
			at: new Date(1760000000000).toISOString(),
			action: "copilot.cfb_seat_assignment_created",
			actor: "admin",
			target_user: "octo",
			target_team: "",
			operation_type: "",
		});
		expect(auditEventOf({ action: "repo.create", "@timestamp": 1 })).toBeNull();
	});

	it("follows the cursor only on the API host", async () => {
		expect(nextLink('<https://api.github.com/orgs/acme/audit-log?after=x>; rel="next"', "https://api.github.com")).toBe(
			"https://api.github.com/orgs/acme/audit-log?after=x"
		);
		expect(nextLink('<https://evil.example/x>; rel="next"', "https://api.github.com")).toBeNull();
		fetchMock
			.mockResolvedValueOnce(
				respond(200, [{ action: "copilot.policy_changed", "@timestamp": 1760000000000, actor: "a" }], {
					link: '<https://api.github.com/orgs/acme/audit-log?after=c2>; rel="next"',
				})
			)
			.mockResolvedValueOnce(respond(200, []));
		const events = await readAuditEvents(client, "2026-07-01");
		expect(events).toHaveLength(1);
		expect(fetchMock.mock.calls[0][0]).toContain("phrase=action%3Acopilot%20created%3A%3E%3D2026-07-01");
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});
});
