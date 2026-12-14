/**
 * @jest-environment node
 *
 * SHIELD: activity provenance — records assembled at ingest. A coding-agent
 * span becomes one record with every field the hooks send; Data retention
 * runs first, so with "Actions (tokenized)" off a record keeps only the kind
 * of action; credentials in what a client sent are tokenized again; and a
 * record's hash is the hash of its canonical serialisation.
 */
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { applyContentPolicy } from "@/lib/platform/retention/apply";
import { DEFAULT_DATA_RETENTION, STRICTEST_DATA_RETENTION, type DataRetentionSettings } from "@/lib/platform/retention/model";
import type { ContentPolicy } from "@/lib/platform/retention/store";
import { recordFromSpan, recordsFromTraces, parseDelegation } from "@/lib/platform/provenance/assemble";
import { canonicalRecord, recordHash, type ProvenanceRecord } from "@/lib/platform/provenance/record";
import { registerProvenanceSink } from "@/lib/platform/provenance/sink";
import { recordFromGatewayCall, recordFromProxyDecision } from "@/lib/platform/provenance/sources";

const TENANT = "cfg_tenant_a";
const s = (v: string) => ({ stringValue: v });
const kv = (key: string, value: Record<string, unknown>) => ({ key, value });
const SECRET = "Zq9Xw7Vk5Jp3";

const resource = () => [
	kv("service.name", s("claude-code")),
	kv("host.name", s("ana-mbp")),
	kv("os.type", s("darwin")),
	kv("host.arch", s("arm64")),
	kv("coding_agent.exec.shell", s("zsh")),
	kv("coding_agent.exec.environment", s("workstation")),
	kv("coding_agent.os_user", s("ana")),
	kv("coding_agent.identity.aws.profile", s("prod-admin")),
	kv("coding_agent.policy.permission_mode", s("default")),
	kv("coding_agent.session.id", s("sess-1")),
	kv("shield360.collector.id", s("col-9")),
];

const toolSpan = (attrs: ReturnType<typeof kv>[], over: Record<string, unknown> = {}) => ({
	traceId: "0af7651916cd43dd8448eb211c80319c",
	spanId: "b7ad6b7169203331",
	parentSpanId: "00f067aa0ba902b7",
	name: "coding_agent.tool.call",
	startTimeUnixNano: "1790000000000000000",
	endTimeUnixNano: "1790000001500000000",
	status: {},
	attributes: [
		kv("coding_agent.client", s("claude-code")),
		kv("gen_ai.tool.name", s("Bash")),
		kv("gen_ai.tool.call.id", s("toolu_1")),
		kv("gen_ai.request.model", s("claude-sonnet-4-5")),
		kv("user.email", s("ana@example.com")),
		...attrs,
	],
	...over,
});

const request = (spans: unknown[]) => ({ resourceSpans: [{ resource: { attributes: resource() }, scopeSpans: [{ spans }] }] });

const policy = (settings: DataRetentionSettings, actionKey?: string): ContentPolicy => ({
	tenantId: TENANT,
	organisationId: "org_a",
	settings,
	// SHIELD: the organisation records provenance (ProvenanceSetting).
	recordProvenance: true,
	contentCapture: "metadata_only",
	...(actionKey ? { actionKey } : {}),
});

const PRIVILEGED = `aws --profile prod-admin iam attach-user-policy --user-name bob --policy-arn arn:aws:iam::123456789012:policy/x && PGPASSWORD=${SECRET} psql -h db.internal -d ledger`;

describe("recordFromSpan", () => {
	it("assembles every field a coding-agent tool span carries", () => {
		const span = toolSpan([
			kv("coding_agent.action.type", s("cloud_cli")),
			kv("coding_agent.action.text", s("aws --profile prod-admin iam attach-user-policy --user-name bob --policy-arn arn:aws:iam::123456789012:policy/x")),
			kv("coding_agent.tool.exit_code", { intValue: "0" }),
			kv("coding_agent.approval.decision", s("allow_once")),
			kv("coding_agent.approval.by", s("ana@example.com")),
			kv("coding_agent.approval.at", s("2026-09-20T10:00:00Z")),
			kv("coding_agent.approval.source", s("permission_prompt")),
		]);
		const r = recordFromSpan(request([]).resourceSpans[0].resource.attributes, span, { tenantId: TENANT, settings: DEFAULT_DATA_RETENTION })!;
		expect(r).toMatchObject({
			tenantId: TENANT,
			source: "coding_agent",
			agent: "claude-code",
			model: "claude-sonnet-4-5",
			actionType: "cloud_cli",
			actionTool: "Bash",
			actionRetained: true,
			target: expect.objectContaining({ kind: "cloud", cloudProvider: "aws", cloudService: "iam", cloudAccount: "123456789012" }),
			hostName: "ana-mbp",
			hostId: "col-9",
			osType: "darwin",
			osArch: "arm64",
			shell: "zsh",
			execEnvironment: "workstation",
			person: "ana@example.com",
			osUser: "ana",
			privilegeLevel: "admin",
			result: "success",
			exitCode: 0,
			approvalDecision: "allow_once",
			approvalBy: "ana@example.com",
			approvalAt: "2026-09-20 10:00:00.000",
			sessionId: "sess-1",
			traceId: "0af7651916cd43dd8448eb211c80319c",
			spanId: "b7ad6b7169203331",
			parentSpanId: "00f067aa0ba902b7",
			toolCallId: "toolu_1",
			durationMs: 1500,
			initiatingHuman: "ana@example.com",
			actingPrincipal: "claude-code",
		});
		expect(r.privilegeReasons).toEqual(expect.arrayContaining(["iam_change", "cloud_admin_profile"]));
		expect(r.delegation).toEqual([
			{ type: "human", id: "ana@example.com" },
			{ type: "agent", id: "claude-code", session: "sess-1", grant: "default" },
		]);
		expect(r.recordHash).toBe(recordHash(r));
	});

	it("takes the chain of delegation as the hook sent it, sub-agents included", () => {
		const chain = JSON.stringify([
			{ type: "human", id: "ana@example.com" },
			{ type: "agent", id: "claude-code", session: "parent", grant: "acceptEdits" },
			{ type: "subagent", id: "explorer", session: "child" },
			{ type: "bogus", id: "dropped" },
		]);
		const r = recordFromSpan(resource(), toolSpan([kv("coding_agent.delegation.chain", s(chain)), kv("coding_agent.delegation.acting_principal", s("explorer"))]), {
			tenantId: TENANT,
			settings: DEFAULT_DATA_RETENTION,
		})!;
		expect(r.delegation.map((h) => h.type)).toEqual(["human", "agent", "subagent"]);
		expect(r.actingPrincipal).toBe("explorer");
		expect(parseDelegation("not json")).toBeNull();
	});

	it("records a guard block as denied, with the policy decision", () => {
		const r = recordFromSpan(resource(), { ...toolSpan([kv("coding_agent.guard.kinds", s("api_key")), kv("coding_agent.action.type", s("shell"))]), name: "coding_agent.guard.blocked" }, {
			tenantId: TENANT,
			settings: DEFAULT_DATA_RETENTION,
		})!;
		expect(r).toMatchObject({ result: "denied", policyDecision: "block", policySource: "guard", policyName: "api_key" });
	});

	it("keeps a pull request's URL as the outcome, and costs a session from its own total", () => {
		const pr = recordFromSpan(resource(), { ...toolSpan([kv("coding_agent.git.pull_request.url", s("https://github.com/acme/api/pull/42?x=1"))]), name: "coding_agent.git.pull_request" }, {
			tenantId: TENANT,
			settings: STRICTEST_DATA_RETENTION,
		})!;
		expect(pr.target).toMatchObject({ kind: "git", resource: "github.com/acme/api/pull/42" });
		const session = recordFromSpan(resource(), { ...toolSpan([kv("coding_agent.session.cost_usd", { doubleValue: 1.25 }), kv("coding_agent.session.outcome", s("merged"))]), name: "coding_agent.session" }, {
			tenantId: TENANT,
			settings: DEFAULT_DATA_RETENTION,
		})!;
		expect(session).toMatchObject({ actionType: "session", costUsd: 1.25, sessionOutcome: "merged" });
	});

	it("records SDK tool spans, and ignores spans that are not actions", () => {
		const sdk = recordsFromTraces(
			{
				resourceSpans: [
					{
						resource: { attributes: [kv("service.name", s("billing-agent"))] },
						scopeSpans: [
							{
								spans: [
									{ spanId: "1111111111111111", name: "execute_tool lookup", attributes: [kv("gen_ai.operation.name", s("execute_tool")), kv("gen_ai.tool.name", s("lookup"))] },
									{ spanId: "2222222222222222", name: "chat gpt-4o", attributes: [kv("gen_ai.operation.name", s("chat"))] },
								],
							},
						],
					},
				],
			},
			{ tenantId: TENANT, settings: DEFAULT_DATA_RETENTION }
		);
		expect(sdk).toHaveLength(1);
		expect(sdk[0]).toMatchObject({ source: "sdk", agent: "billing-agent", actionType: "tool", actionTool: "lookup" });
	});
});

describe("at ingest, after Data retention", () => {
	let captured: ProvenanceRecord[] = [];
	beforeEach(() => {
		process.env.PROVENANCE_ENABLED = "true";
		captured = [];
		registerProvenanceSink(async (_tenant, records) => {
			captured.push(...records);
		});
	});
	afterAll(() => {
		delete process.env.PROVENANCE_ENABLED;
		registerProvenanceSink(null);
	});

	const flush = () => new Promise((resolve) => setImmediate(resolve));

	it("with Actions (tokenized) on: the command becomes a tokenized action and its target and privilege are read", async () => {
		// A client at metadata level sends the command, which retention then cuts to its program.
		const req = request([toolSpan([kv("coding_agent.tool.command", s(PRIVILEGED))])]);
		applyContentPolicy("traces", req, policy(DEFAULT_DATA_RETENTION, "k"));
		await flush();
		expect(captured).toHaveLength(1);
		const r = captured[0];
		expect(r.actionRetained).toBe(true);
		expect(r.actionText).toMatch(/PGPASSWORD=\[password:fp_[0-9a-f]{8}\]/);
		expect(r.actionText).not.toContain(SECRET);
		expect(r.actionType).toBe("cloud_cli");
		expect(r.target.cloudProvider).toBe("aws");
		expect(r.privilegeLevel).toBe("admin");
		// The span itself keeps the program alone and the tokenized action.
		const attrs = (req.resourceSpans[0].scopeSpans[0].spans[0] as { attributes: { key: string; value: { stringValue?: string } }[] }).attributes;
		expect(attrs.find((a) => a.key === "coding_agent.tool.command")!.value.stringValue).toBe("aws");
		expect(attrs.find((a) => a.key === "coding_agent.action.text")!.value.stringValue).not.toContain(SECRET);
	});

	// SHIELD: per-organisation recording — an organisation that does not record gets nothing assembled.
	it("assembles nothing for an organization that does not record provenance", async () => {
		const req = request([toolSpan([kv("coding_agent.tool.command", s(PRIVILEGED))])]);
		applyContentPolicy("traces", req, { ...policy(DEFAULT_DATA_RETENTION, "k"), recordProvenance: false });
		await flush();
		expect(captured).toHaveLength(0);
	});

	it("re-tokenizes a raw secret a client put in the action text", async () => {
		const req = request([toolSpan([kv("coding_agent.action.text", s(`vault login --token ${SECRET}`))])]);
		applyContentPolicy("traces", req, policy(DEFAULT_DATA_RETENTION, "k"));
		await flush();
		expect(captured[0].actionText).toMatch(/^vault login --token \[password:fp_[0-9a-f]{8}\]$/);
	});

	it("with Actions (tokenized) off: only the kind of action is kept", async () => {
		const off = { ...DEFAULT_DATA_RETENTION, storeActions: false };
		const req = request([toolSpan([kv("coding_agent.tool.command", s(PRIVILEGED)), kv("coding_agent.action.text", s(PRIVILEGED)), kv("coding_agent.action.type", s("cloud_cli"))])]);
		applyContentPolicy("traces", req, policy(off, "k"));
		await flush();
		const r = captured[0];
		expect(r.actionType).toBe("cloud_cli");
		expect(r.actionText).toBe("");
		expect(r.actionRetained).toBe(false);
		expect(r.target).toMatchObject({ kind: "", host: "", resource: "", cloudProvider: "" });
		// No command-derived privilege; the profile from the machine still counts.
		expect(r.privilegeReasons).not.toContain("iam_change");
		const keys = (req.resourceSpans[0].scopeSpans[0].spans[0] as { attributes: { key: string }[] }).attributes.map((a) => a.key);
		expect(keys).not.toContain("coding_agent.action.text");
		expect(JSON.stringify(captured)).not.toContain(SECRET);
	});

	it("writes nothing for logs or metrics, and nothing without a sink", async () => {
		applyContentPolicy("logs", { resourceLogs: [] }, policy(DEFAULT_DATA_RETENTION));
		registerProvenanceSink(null);
		applyContentPolicy("traces", request([toolSpan([])]), policy(DEFAULT_DATA_RETENTION));
		await flush();
		expect(captured).toHaveLength(0);
	});
});

describe("canonical serialization", () => {
	it("is the same for the same record however its fields were set, and leaves seq and the hash out", () => {
		const r = recordFromSpan(resource(), toolSpan([]), { tenantId: TENANT, settings: DEFAULT_DATA_RETENTION })!;
		const shuffled = Object.fromEntries(Object.entries(r).reverse()) as ProvenanceRecord;
		expect(canonicalRecord(shuffled)).toBe(canonicalRecord(r));
		expect(canonicalRecord({ ...r, seq: "1", recordHash: "x" })).toBe(canonicalRecord(r));
		expect(recordHash({ ...r, actionText: "changed" })).not.toBe(r.recordHash);
		expect(r.recordHash).toMatch(/^[0-9a-f]{64}$/);
	});
});

describe("other sources", () => {
	it("records a gateway call: the agent, its grant, the tool, the decision, the arguments only tokenized", () => {
		const r = recordFromGatewayCall(
			{ tenantId: TENANT, agentId: "agt_1", agentName: "billing-bot", tool: "github.create_issue", resourceId: "res_1", resourceKind: "tool_resource", outcome: "denied", error: "sequence policy: pol_1", sessionId: "mcp-1", args: { token: SECRET, title: "x" } },
			DEFAULT_DATA_RETENTION,
			"k"
		);
		expect(r).toMatchObject({ source: "gateway", actionType: "mcp_tool", result: "denied", policyDecision: "block", policySource: "sequence", actingPrincipal: "billing-bot", sessionId: "mcp-1" });
		expect(r.delegation[0]).toMatchObject({ type: "agent", id: "billing-bot", grant: "tool_resource/res_1" });
		expect(r.actionText).not.toContain(SECRET);
		expect(recordFromGatewayCall({ tenantId: TENANT, agentId: "a", agentName: "a", tool: "t", outcome: "ok", args: { q: 1 } }, STRICTEST_DATA_RETENTION).actionText).toBe("");
	});

	it("records an AI proxy decision as an AI request, never with the prompt", () => {
		const r = recordFromProxyDecision(
			TENANT,
			{ "shield360.guard.source": "proxy", "shield360.guard.event_id": "ev1", "shield360.guard.action": "blocked", "shield360.guard.client": "openai-api", "shield360.guard.kinds": "api_key", "gen_ai.request.model": "gpt-4o", "user.name": "ana", "host.name": "ana-mbp", "gen_ai.usage.input_tokens": 12 },
			"2026-09-20 10:00:00.000",
			"col-9"
		)!;
		expect(r).toMatchObject({ source: "proxy", actionType: "ai_request", result: "denied", policyDecision: "block", model: "gpt-4o", provider: "openai", person: "ana", inputTokens: 12 });
		expect(recordFromProxyDecision(TENANT, { "shield360.guard.source": "extension", "shield360.guard.event_id": "e" }, "2026-09-20 10:00:00.000", "c")).toBeNull();
	});
});
