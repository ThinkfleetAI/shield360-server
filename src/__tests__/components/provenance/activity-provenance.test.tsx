/**
 * @jest-environment jsdom
 *
 * SHIELD: activity provenance — the Monitor page: the cost tiles and the
 * timeline, a record opened with every group of fields and its chain of
 * delegation, and the empty, forbidden and error states.
 */
jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));

import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom";
import ActivityProvenance from "@/components/(playground)/provenance/activity-provenance";
import getMessage from "@/constants/messages";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";

const m = getMessage();
const FILTER = { timeLimit: { start: "2026-09-01T00:00:00.000Z", end: "2026-09-08T00:00:00.000Z" } };

const ROW = {
	recordId: "0123456789abcdef0123456789abcdef",
	seq: "1",
	occurredAt: "2026-09-02 10:00:00.000",
	endedAt: "2026-09-02 10:00:01.000",
	durationMs: 1000,
	source: "coding_agent",
	agent: "claude-code",
	agentVersion: "2.1",
	agentId: "",
	model: "claude-sonnet-4-5",
	provider: "anthropic",
	actionType: "cloud_cli",
	actionTool: "Bash",
	actionText: "aws iam attach-user-policy --user-name bob",
	actionRetained: true,
	target: { kind: "cloud", host: "", resource: "bob", database: "", cloudProvider: "aws", cloudAccount: "123456789012", cloudRegion: "", cloudService: "iam", k8sContext: "", k8sNamespace: "", gitRemote: "", pathCategory: "" },
	cloudResourceKey: "aws:123456789012::bob",
	hostName: "ana-mbp",
	hostId: "col-9",
	containerId: "",
	osType: "darwin",
	osArch: "arm64",
	shell: "zsh",
	runtime: "",
	execEnvironment: "workstation",
	ciProvider: "",
	person: "ana@example.com",
	osUser: "ana",
	serviceAccount: "",
	cloudIdentity: "aws:prod-admin",
	privilegeLevel: "admin",
	privilegeReasons: ["iam_change"],
	assumedRole: "",
	permissionMode: "default",
	result: "success",
	exitCode: 0,
	errorType: "",
	policyDecision: "none",
	policySource: "",
	policyName: "",
	approvalDecision: "allow_once",
	approvalBy: "ana@example.com",
	approvalAt: "2026-09-02 09:59:59.000",
	approvalSource: "permission_prompt",
	overrideMarker: false,
	delegation: [
		{ type: "human", id: "ana@example.com" },
		{ type: "agent", id: "claude-code", session: "sess-1", grant: "default" },
	],
	initiatingHuman: "ana@example.com",
	actingPrincipal: "claude-code",
	sessionId: "sess-1",
	traceId: "0af7651916cd43dd8448eb211c80319c",
	spanId: "b7ad6b7169203331",
	parentSpanId: "",
	parentSessionId: "",
	runId: "",
	toolCallId: "toolu_1",
	inputTokens: 0,
	outputTokens: 0,
	costUsd: 0.25,
	toolCostUsd: 0,
	sessionOutcome: "",
	recordHash: "f".repeat(64),
};

const SUMMARY = { actions: 1, succeeded: 1, failed: 0, denied: 0, privileged: 1, approvals: 1, agents: 1, people: 1, options: { agents: ["claude-code"], models: [], people: [], hosts: [] } };
const COST = {
	window: { start: "", end: "" },
	costOfAutonomyUsd: 12.5,
	toolCostUsd: 0,
	actions: 10,
	successfulActions: 8,
	failedOrDeniedActions: 2,
	costPerSuccessfulActionUsd: 1.5625,
	wastedCostUsd: 2.5,
	byOutcome: [{ outcome: "merged", sessions: 2, costUsd: 10, costPerSessionUsd: 5 }],
	pullRequests: { merged: 2, costUsd: 10, costPerMergedPullRequestUsd: 5 },
	ticketsLinked: false,
};

let reply: (url: string) => { status: number; body: unknown };

beforeEach(() => {
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => {
		if (selector === getPingStatus) return "success";
		if (selector === getFilterDetails) return FILTER;
		return undefined;
	});
	reply = (url) => {
		if (url.startsWith("/api/provenance/cost")) return { status: 200, body: { data: COST } };
		if (url.startsWith("/api/provenance/record")) return { status: 200, body: { data: { record: ROW, approvals: [] } } };
		if (url.startsWith("/api/provenance")) return { status: 200, body: { data: { rows: [ROW], next: null, summary: SUMMARY } } };
		return { status: 404, body: {} };
	};
	global.fetch = jest.fn(async (url: string) => {
		const r = reply(String(url));
		return { ok: r.status < 400, status: r.status, json: async () => r.body, headers: new Headers() } as Response;
	}) as unknown as typeof fetch;
});

it("shows the cost of autonomy and the timeline", async () => {
	render(<ActivityProvenance />);
	await waitFor(() => expect(screen.getByText("aws iam attach-user-policy --user-name bob")).toBeInTheDocument());
	expect(screen.getByText(m.PROVENANCE_TILE_COST_OF_AUTONOMY)).toBeInTheDocument();
	expect(screen.getByText("$12.50")).toBeInTheDocument();
	expect(screen.getAllByText("$1.56").length).toBeGreaterThan(0);
	expect(screen.getAllByText(m.PROVENANCE_PRIVILEGE_LABELS.admin).length).toBeGreaterThan(0);
	expect(screen.getByText(m.PROVENANCE_APPROVED_BY_SHORT("ana@example.com"))).toBeInTheDocument();
	const listCall = (global.fetch as jest.Mock).mock.calls.map(([u]) => String(u)).find((u) => u.startsWith("/api/provenance?"))!;
	expect(listCall).toContain("start=2026-09-01T00%3A00%3A00.000Z");
});

it("opens a record with every group and its chain of delegation", async () => {
	render(<ActivityProvenance />);
	await waitFor(() => expect(screen.getByText("aws iam attach-user-policy --user-name bob")).toBeInTheDocument());
	fireEvent.click(screen.getByText("aws iam attach-user-policy --user-name bob"));
	await waitFor(() => expect(screen.getByText(m.PROVENANCE_GROUP_WHERE)).toBeInTheDocument());
	expect(screen.getByText(m.PROVENANCE_DETAIL_TITLE)).toBeInTheDocument();
	for (const group of [m.PROVENANCE_GROUP_WHERE, m.PROVENANCE_GROUP_SECURITY, m.PROVENANCE_GROUP_AUTHORITY, m.PROVENANCE_GROUP_POLICY, m.PROVENANCE_GROUP_COST, m.PROVENANCE_GROUP_CORRELATION]) {
		expect(screen.getAllByText(group).length).toBeGreaterThan(0);
	}
	expect(screen.getByText(m.PROVENANCE_AUTHORITY_LINE("ana@example.com", "claude-code"))).toBeInTheDocument();
	expect(screen.getByRole("link", { name: m.PROVENANCE_LINK_TRACE })).toHaveAttribute("href", "/telemetry/traces/b7ad6b7169203331");
});

it("says when there is nothing, when the role may not read it, and when it failed", async () => {
	reply = (url) => (url.startsWith("/api/provenance/cost") ? { status: 200, body: { data: COST } } : { status: 200, body: { data: { rows: [], next: null, summary: SUMMARY } } });
	const { unmount } = render(<ActivityProvenance />);
	await waitFor(() => expect(screen.getByText(m.PROVENANCE_EMPTY_TITLE)).toBeInTheDocument());
	unmount();

	reply = () => ({ status: 403, body: {} });
	const forbidden = render(<ActivityProvenance />);
	await waitFor(() => expect(screen.getByText(m.PROVENANCE_FORBIDDEN)).toBeInTheDocument());
	forbidden.unmount();

	reply = () => ({ status: 500, body: {} });
	render(<ActivityProvenance />);
	await waitFor(() => expect(screen.getByText(m.PROVENANCE_LOAD_FAILED)).toBeInTheDocument());
	expect(screen.getByRole("button", { name: m.PROVENANCE_RETRY })).toBeInTheDocument();
});

// SHIELD: activity provenance integrity — "Verify integrity".
it("verifies the integrity of the time range shown, and says where the chain breaks", async () => {
	const verified = {
		ok: true,
		from: "1",
		to: "40",
		checked: 40,
		firstBrokenSeq: null,
		counts: { missing: 0, duplicate: 0, record_hash: 0, link: 0, chain_hash: 0 },
		issues: [],
		checkpoints: { checked: 2, valid: 2, failures: [] },
		uncheckpointed: 3,
		headMismatch: false,
		beyondHead: 0,
		verifiedAt: "2026-10-01T00:00:00.000Z",
	};
	let verify: { status: number; body: unknown } = { status: 200, body: { data: verified } };
	const base = reply;
	reply = (url) => (url.startsWith("/api/provenance/verify") ? verify : base(url));
	render(<ActivityProvenance />);
	await waitFor(() => expect(screen.getByText("aws iam attach-user-policy --user-name bob")).toBeInTheDocument());

	fireEvent.click(screen.getByRole("button", { name: m.PROVENANCE_VERIFY_ACTION }));
	await waitFor(() => expect(screen.getByText(m.PROVENANCE_VERIFY_OK(40, "1", "40"))).toBeInTheDocument());
	expect(screen.getByText(m.PROVENANCE_VERIFY_CHECKPOINTS(2, 2))).toBeInTheDocument();
	expect(screen.getByText(m.PROVENANCE_VERIFY_UNSIGNED(3))).toBeInTheDocument();
	const verifyCall = (global.fetch as jest.Mock).mock.calls.map(([u]) => String(u)).find((u) => u.startsWith("/api/provenance/verify"))!;
	expect(verifyCall).toContain("start=2026-09-01T00%3A00%3A00.000Z");

	verify = { status: 200, body: { data: { ...verified, erased: { count: 2, auditEventIds: ["a1"] }, expired: { count: 30, throughSeq: "30" } } } };
	fireEvent.click(screen.getByRole("button", { name: m.PROVENANCE_VERIFY_ACTION }));
	await waitFor(() => expect(screen.getByText(m.PROVENANCE_VERIFY_ERASED(2, 1))).toBeInTheDocument());
	expect(screen.getByText(m.PROVENANCE_VERIFY_EXPIRED(30, "30"))).toBeInTheDocument();
	expect(screen.getByText(m.PROVENANCE_VERIFY_OK(40, "1", "40"))).toBeInTheDocument();

	verify = { status: 200, body: { data: { ...verified, ok: false, firstBrokenSeq: "17", counts: { ...verified.counts, record_hash: 1, missing: 2 } } } };
	fireEvent.click(screen.getByRole("button", { name: m.PROVENANCE_VERIFY_ACTION }));
	await waitFor(() => expect(screen.getByText(m.PROVENANCE_VERIFY_BROKEN("17"))).toBeInTheDocument());
	expect(screen.getByText(new RegExp(m.PROVENANCE_VERIFY_ISSUE_LABELS.record_hash))).toBeInTheDocument();
	expect(screen.getByText(new RegExp(m.PROVENANCE_VERIFY_ISSUE_LABELS.missing))).toBeInTheDocument();

	verify = { status: 500, body: {} };
	fireEvent.click(screen.getByRole("button", { name: m.PROVENANCE_VERIFY_ACTION }));
	await waitFor(() => expect(screen.getByText(m.PROVENANCE_VERIFY_FAILED)).toBeInTheDocument());

	verify = { status: 200, body: { data: { ...verified, empty: true, checked: 0 } } };
	fireEvent.click(screen.getByRole("button", { name: m.PROVENANCE_VERIFY_ACTION }));
	await waitFor(() => expect(screen.getByText(m.PROVENANCE_VERIFY_EMPTY)).toBeInTheDocument());
});

// SHIELD: recording switched off (PROVENANCE_ENABLED), and records lost on write.
it("says when recording is disabled, and verification reports disabled rather than broken", async () => {
	const base = reply;
	let verify: { status: number; body: unknown } = { status: 200, body: { data: { ok: true, empty: true, disabled: true, checked: 0, counts: {}, checkpoints: { checked: 0, valid: 0, failures: [] } } } };
	reply = (url) => {
		if (url.startsWith("/api/provenance/verify")) return verify;
		if (url.startsWith("/api/provenance?")) return { status: 200, body: { data: { rows: [], next: null, summary: SUMMARY, recording: false } } };
		return base(url);
	};
	render(<ActivityProvenance />);
	await waitFor(() => expect(screen.getByText(m.PROVENANCE_RECORDING_DISABLED_TITLE)).toBeInTheDocument());
	expect(screen.getByText(m.PROVENANCE_RECORDING_DISABLED_BODY)).toBeInTheDocument();
	fireEvent.click(screen.getByRole("button", { name: m.PROVENANCE_VERIFY_ACTION }));
	await waitFor(() => expect(screen.getByText(m.PROVENANCE_VERIFY_DISABLED)).toBeInTheDocument());
	expect(screen.queryByText(m.PROVENANCE_VERIFY_FAILED)).not.toBeInTheDocument();

	verify = {
		status: 200,
		body: {
			data: {
				ok: true,
				from: "1",
				to: "10",
				checked: 7,
				firstBrokenSeq: null,
				categories: { ok: 7, erased: 0, expired: 0, writeFailed: 3, tampered: 0, signatureFailures: 0 },
				counts: {},
				issues: [],
				checkpoints: { checked: 0, valid: 0, failures: [] },
				uncheckpointed: 0,
				headMismatch: false,
				beyondHead: 0,
			},
		},
	};
	fireEvent.click(screen.getByRole("button", { name: m.PROVENANCE_VERIFY_ACTION }));
	await waitFor(() => expect(screen.getByText(m.PROVENANCE_VERIFY_WRITE_FAILED(3))).toBeInTheDocument());
	expect(screen.getByText(m.PROVENANCE_VERIFY_OK(7, "1", "10"))).toBeInTheDocument();
});
