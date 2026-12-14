/**
 * @jest-environment node
 *
 * SHIELD: data retention — taking content out of OTLP telemetry. Every key
 * family, span events, log bodies, status messages, numbers under content
 * keys, collector events as log records, personal-data masking on and off,
 * the row-level fallback and the in-flight observer.
 */
import { contentFamilyOf, retainOtlpRequest, retainRows, type InFlightItem } from "@/lib/platform/retention/content";
import { DEFAULT_DATA_RETENTION, type DataRetentionSettings } from "@/lib/platform/retention/model";

const NOTHING = DEFAULT_DATA_RETENTION;
const PROMPTS: DataRetentionSettings = { ...NOTHING, storeContent: true };
const EVERYTHING: DataRetentionSettings = { storeContent: true, storeToolContent: true, storeSensitiveValues: true, storeFreeText: true, storeActions: true, maskPii: false };

const s = (stringValue: string) => ({ stringValue });
type KV = { key: string; value: Record<string, unknown> };
const kv = (key: string, value: Record<string, unknown>): KV => ({ key, value });

function traces(attributes: KV[], extra: Record<string, unknown> = {}) {
	return {
		resourceSpans: [
			{
				resource: { attributes: [kv("service.name", s("app"))] },
				scopeSpans: [{ spans: [{ name: "chat gpt-4o", attributes, ...extra }] }],
			},
		],
	};
}
const spanOf = (req: ReturnType<typeof traces>) => req.resourceSpans[0].scopeSpans[0].spans[0] as Record<string, any>;
const keysOf = (list: KV[]) => list.map((a) => a.key);

describe("contentFamilyOf", () => {
	it.each([
		// OpenTelemetry GenAI, current and older conventions
		"gen_ai.input.messages",
		"gen_ai.output.messages",
		"gen_ai.system_instructions",
		"gen_ai.prompt",
		"gen_ai.completion",
		"gen_ai.content.prompt",
		"gen_ai.content.completion",
		"gen_ai.prompt.0.content",
		"gen_ai.prompt.3.role",
		"gen_ai.completion.0.content",
		"gen_ai.request.input",
		// generic and vendor keys
		"input",
		"output",
		"prompt",
		"user_prompt",
		"claude_code.prompt",
		"claude_code.input",
		// OpenInference
		"input.value",
		"output.value",
		"llm.input_messages.0.message.content",
		"llm.output_messages.0.message.content",
		// Vercel AI SDK, OpenLLMetry
		"ai.prompt.messages",
		"ai.response.text",
		"traceloop.entity.input",
		// anything ending in a content word
		"my_framework.message.content",
		"agent.thinking",
	])("treats %s as prompt content", (key) => {
		expect(contentFamilyOf(key, s("x"))).toBe("prompt");
	});

	it.each([
		"gen_ai.tool.call.arguments",
		"gen_ai.tool.call.result",
		"tool_input",
		"tool_result",
		"tool_parameters",
		"db.query.text",
		"db.statement",
		"coding_agent.tool.command",
		"coding_agent.git.commit.message",
		"coding_agent.git.pull_request.title",
		"llm.tools.0.tool.json_schema",
		"my_agent.tool_call.arguments",
		"function.arguments",
	])("treats %s as tool content", (key) => {
		expect(contentFamilyOf(key, s("x"))).toBe("tool");
	});

	it.each([
		"gen_ai.request.model",
		"gen_ai.response.model",
		"gen_ai.operation.name",
		"gen_ai.usage.input_tokens",
		"gen_ai.tool.name",
		"service.name",
		"http.response.status_code",
		"exception.type",
		"shield360.guard.findings",
		"coding_agent.guard.action",
	])("leaves %s alone", (key) => {
		expect(contentFamilyOf(key, s("x"))).toBeNull();
	});

	it("never treats a number or a flag as content, nor a count written as text", () => {
		expect(contentFamilyOf("llm.token_count.prompt", { intValue: "40" })).toBeNull();
		expect(contentFamilyOf("gen_ai.prompt.tokens", { doubleValue: 3 })).toBeNull();
		expect(contentFamilyOf("llm.token_count.prompt", s("40"))).toBeNull();
		expect(contentFamilyOf("gen_ai.prompt", { boolValue: true })).toBeNull();
		// A list or map is text.
		expect(contentFamilyOf("gen_ai.input.messages", { arrayValue: { values: [s("hi")] } })).toBe("prompt");
	});
});

describe("retainOtlpRequest on traces", () => {
	const attributes = () => [
		kv("gen_ai.request.model", s("gpt-4o")),
		kv("gen_ai.usage.input_tokens", { intValue: "12" }),
		kv("gen_ai.prompt.0.content", s("email me at ana@example.com")),
		kv("gen_ai.input.messages", { arrayValue: { values: [{ kvlistValue: { values: [kv("content", s("card 4242 4242 4242 4242"))] } }] } }),
		kv("gen_ai.tool.call.arguments", s('{"path":"/etc/passwd"}')),
		kv("coding_agent.tool.command", s("curl -H 'Authorization: Bearer abc' https://x")),
		kv("db.statement", s("select * from people")),
	];

	it("drops every content attribute, span event content and the status message by default", () => {
		const req = traces(attributes(), {
			events: [{ name: "gen_ai.content.prompt", attributes: [kv("gen_ai.prompt", s("event text"))] }],
			status: { code: 2, message: "provider error: ana@example.com is not allowed" },
		});
		const summary = retainOtlpRequest("traces", req, NOTHING);
		const span = spanOf(req);
		// SHIELD: activity provenance — the default keeps the tokenized action.
		expect(keysOf(span.attributes)).toEqual(["gen_ai.request.model", "gen_ai.usage.input_tokens", "coding_agent.tool.command", "coding_agent.action.text"]);
		expect(span.attributes[2].value.stringValue).toBe("curl");
		// The action is the whole command, its bearer token replaced by a token (no key here: type only).
		expect(span.attributes[3].value.stringValue).toBe("curl -H 'Authorization: Bearer [token]' https://x");
		expect(span.events[0].attributes).toEqual([]);
		expect(span.status.message).toBeUndefined();
		expect(span.status.code).toBe(2);
		expect(span.name).toBe("chat gpt-4o");
		expect(summary.removed).toBeGreaterThanOrEqual(5);
		expect(summary.statuses).toBe(1);
	});

	it("keeps prompt content alone when only prompts are stored, with personal data masked", () => {
		const req = traces(attributes(), { status: { message: "bad: ana@example.com" } });
		retainOtlpRequest("traces", req, PROMPTS);
		const span = spanOf(req);
		expect(keysOf(span.attributes)).toEqual(["gen_ai.request.model", "gen_ai.usage.input_tokens", "gen_ai.prompt.0.content", "gen_ai.input.messages", "coding_agent.tool.command", "coding_agent.action.text"]);
		const text = JSON.stringify(span);
		expect(text).toContain("[email]");
		expect(text).toContain("[payment_card]");
		expect(text).not.toContain("ana@example.com");
		expect(text).not.toContain("4242 4242");
	});

	it("keeps everything unmasked when the organization stores everything and does not mask", () => {
		const req = traces(attributes());
		retainOtlpRequest("traces", req, EVERYTHING);
		expect(JSON.stringify(spanOf(req))).toContain("ana@example.com");
		expect(keysOf(spanOf(req).attributes)).toHaveLength(8);
	});

	it("leaves the status message of a span that is not about AI", () => {
		const req = { resourceSpans: [{ scopeSpans: [{ spans: [{ name: "GET /health", attributes: [kv("http.route", s("/health"))], status: { message: "timeout" } }] }] }] };
		retainOtlpRequest("traces", req, NOTHING);
		expect((req.resourceSpans[0].scopeSpans[0].spans[0] as any).status.message).toBe("timeout");
	});

	it("takes content out of resource attributes too", () => {
		const req = traces([]);
		req.resourceSpans[0].resource.attributes.push(kv("prompt", s("hidden")));
		retainOtlpRequest("traces", req, NOTHING);
		expect(keysOf(req.resourceSpans[0].resource.attributes)).toEqual(["service.name"]);
	});

	it("hands every piece of content to an observer before it is dropped", () => {
		const seen: InFlightItem[] = [];
		const req = traces(attributes(), { status: { message: "x" } });
		retainOtlpRequest("traces", req, NOTHING, (item) => seen.push(item));
		expect(seen.map((i) => i.key)).toEqual(expect.arrayContaining(["gen_ai.prompt.0.content", "gen_ai.tool.call.arguments", "status.message"]));
		expect(seen.find((i) => i.key === "gen_ai.prompt.0.content")).toMatchObject({ family: "prompt", location: "span", value: s("email me at ana@example.com") });
	});
});

describe("retainOtlpRequest on logs", () => {
	function logs(records: Record<string, unknown>[]) {
		return { resourceLogs: [{ resource: { attributes: [] }, scopeLogs: [{ logRecords: records }] }] };
	}
	const recordsOf = (req: ReturnType<typeof logs>) => req.resourceLogs[0].scopeLogs[0].logRecords as Record<string, any>[];

	it("drops the body of AI events and content attributes, and leaves application logs alone", () => {
		const req = logs([
			{ eventName: "gen_ai.user.message", body: { kvlistValue: { values: [kv("content", s("private question"))] } }, attributes: [kv("gen_ai.system", s("openai"))] },
			{ attributes: [kv("event.name", s("claude_code.user_prompt")), kv("prompt", s("refactor this")), kv("prompt_length", { intValue: "13" })], body: s("claude_code.user_prompt") },
			{ eventName: "claude_code.tool_result", attributes: [kv("tool_parameters", s('{"command":"rm -rf /"}')), kv("tool_name", s("Bash"))] },
			{ body: s("GET /health 200"), attributes: [kv("http.route", s("/health"))] },
		]);
		const summary = retainOtlpRequest("logs", req, NOTHING);
		const [ai, vendor, tool, app] = recordsOf(req);
		expect(ai.body).toBeUndefined();
		expect(keysOf(vendor.attributes)).toEqual(["event.name", "prompt_length"]);
		expect(vendor.body).toBeUndefined();
		expect(keysOf(tool.attributes)).toEqual(["tool_name"]);
		expect(app.body).toEqual(s("GET /health 200"));
		expect(summary.bodies).toBe(2);
	});

	// SHIELD: application logs — an application's own message is kept, not
	// treated as AI content, with personal data masked unless the setting keeps it.
	it("keeps an application log's message with personal data masked", () => {
		const req = logs([{ body: s("payment failed for ana@example.com"), severityText: "ERROR", attributes: [kv("http.route", s("/pay"))] }]);
		const summary = retainOtlpRequest("logs", req, NOTHING);
		expect(recordsOf(req)[0].body).toEqual(s("payment failed for [email]"));
		expect(summary.masked).toBe(1);
		expect(summary.bodies).toBe(0);
	});

	it("keeps an application log's personal data when the setting keeps it", () => {
		const req = logs([{ body: s("payment failed for ana@example.com") }]);
		retainOtlpRequest("logs", req, EVERYTHING);
		expect(recordsOf(req)[0].body).toEqual(s("payment failed for ana@example.com"));
	});

	it("masks an application log's message in the row-level fallback too", () => {
		const rows: Record<string, unknown>[] = [{ Body: "card holder ana@example.com", LogAttributes: {}, ResourceAttributes: {} }];
		retainRows("logs", rows, NOTHING);
		expect(rows[0].Body).toBe("card holder [email]");
	});

	it("keeps an AI event's body when prompts are stored, masked", () => {
		const req = logs([{ eventName: "gen_ai.user.message", body: s("call me on +44 20 7946 0958") }]);
		retainOtlpRequest("logs", req, PROMPTS);
		expect(recordsOf(req)[0].body).toEqual(s("call me on [phone]"));
	});

	it("applies the events route's rules to Shield360's own records sent as logs", () => {
		const req = logs([
			{
				eventName: "shield360.guard.decision",
				attributes: [
					kv("shield360.guard.kinds", s("ssn")),
					kv("shield360.guard.findings", s('[{"kind":"ssn","masked":"123-45-6789","fingerprint":"0123456789abcdef"}]')),
					kv("shield360.guard.fingerprints", s("0123456789abcdef")),
					kv("shield360.guard.override_reason", s("my boss said so")),
				],
			},
		]);
		retainOtlpRequest("logs", req, NOTHING);
		const attrs = Object.fromEntries(recordsOf(req)[0].attributes.map((a: KV) => [a.key, a.value.stringValue]));
		expect(attrs).toEqual({
			"shield360.guard.kinds": "ssn",
			"shield360.guard.findings": '[{"kind":"ssn"}]',
			"shield360.guard.override_reason": "[reason given]",
		});
	});
});

describe("retainOtlpRequest on metrics", () => {
	it("takes content out of data point attributes", () => {
		const req = {
			resourceMetrics: [{ scopeMetrics: [{ metrics: [{ name: "m", sum: { dataPoints: [{ attributes: [kv("prompt", s("x")), kv("gen_ai.request.model", s("gpt"))] }] } }] }] }],
		};
		retainOtlpRequest("metrics", req, NOTHING);
		expect(keysOf((req.resourceMetrics[0].scopeMetrics[0].metrics[0].sum.dataPoints[0] as any).attributes)).toEqual(["gen_ai.request.model"]);
	});
});

describe("retainRows (the fail-closed fallback)", () => {
	it("strips content from span rows, events, AI status messages and AI log bodies", () => {
		const spans = [
			{
				SpanName: "chat",
				ResourceAttributes: { "service.name": "app" },
				SpanAttributes: { "gen_ai.prompt": "hi", "gen_ai.request.model": "gpt", "coding_agent.tool.command": "ls -la /secret" },
				"Events.Attributes": [{ "gen_ai.completion": "there" }],
				StatusMessage: "failed: hi",
			},
		];
		retainRows("traces", spans, NOTHING);
		expect(spans[0].SpanAttributes).toEqual({ "gen_ai.request.model": "gpt", "coding_agent.tool.command": "ls" });
		expect(spans[0]["Events.Attributes"]).toEqual([{}]);
		expect(spans[0].StatusMessage).toBe("");
		const logRows = [
			{ EventName: "gen_ai.assistant.message", Body: "answer", LogAttributes: { "gen_ai.system": "openai" } },
			{ EventName: "", Body: "plain log", LogAttributes: {} },
		];
		retainRows("logs", logRows, NOTHING);
		expect(logRows[0].Body).toBe("");
		expect(logRows[1].Body).toBe("plain log");
	});
});
