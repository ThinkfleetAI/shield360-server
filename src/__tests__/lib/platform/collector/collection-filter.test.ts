import {
	COMMAND_ATTRIBUTE,
	filterCollectorEvents,
	narrowOtlpRequest,
} from "@/lib/platform/collector/collection-filter";
import type { CollectionLevels } from "@/lib/platform/collector/collection-levels";
import { resolveCollection } from "@/lib/platform/collector/collection-levels";
import { COLLECTOR_EVENTS } from "@/lib/platform/collector/tables";

const TOP: CollectionLevels = { browsing: "full", network: "fingerprints", contentCapture: "full", aiSoftware: "on" };

/** alice is narrowed; everyone else gets the organisation's levels. */
function lookup(org: CollectionLevels, overrides: Record<string, Partial<CollectionLevels>>) {
	return (names: unknown[]) => resolveCollection(org, names.map((n) => overrides[String(n).toLowerCase()]));
}

const visit = (url: string, user?: string) => ({
	name: COLLECTOR_EVENTS.browsingVisit,
	time: "2026-09-27T10:00:00Z",
	attrs: { "url.full": url, "shield360.browsing.level": "full", ...(user ? { "user.name": user } : {}) },
});
const observation = (user?: string) => ({
	name: COLLECTOR_EVENTS.networkObservation,
	attrs: { "process.executable.name": "python", "shield360.key_fingerprints": "sk-...abcd", ...(user ? { "user.name": user } : {}) },
});
const usage = { name: COLLECTOR_EVENTS.usage, attrs: { "gen_ai.request.model": "claude" } };

describe("filterCollectorEvents", () => {
	it("drops browsing and network records for a person narrowed to off, and keeps everyone else's", () => {
		const levels = lookup(TOP, { alice: { browsing: "off", network: "off" } });
		const out = filterCollectorEvents(
			[visit("https://a.example/secret?q=1", "alice"), visit("https://b.example/page", "bob"), observation("alice"), observation("bob"), usage],
			{ "user.name": "alice" },
			levels
		);
		expect(out.summary.dropped).toBe(2);
		expect(out.events.map((e) => (e.attrs as Record<string, unknown>)["user.name"] ?? "report")).toEqual(["bob", "bob", "report"]);
	});

	it("uses the report's person when a record names nobody", () => {
		const levels = lookup(TOP, { alice: { browsing: "off" } });
		const out = filterCollectorEvents([visit("https://a.example/x")], { "user.name": "Alice" }, levels);
		expect(out.events).toHaveLength(0);
	});

	it("cuts full URLs to the domain for a person narrowed to domains", () => {
		const levels = lookup(TOP, { alice: { browsing: "domains" } });
		const out = filterCollectorEvents([visit("https://docs.example.com/private/path?token=x", "alice")], {}, levels);
		expect(out.events[0].attrs).toMatchObject({ "url.full": "https://docs.example.com", "shield360.browsing.level": "domains" });
		expect(out.summary.narrowed).toBe(1);
	});

	it("drops a domains-level visit whose URL cannot be read, rather than keep it whole", () => {
		const levels = lookup({ ...TOP, browsing: "domains" }, {});
		expect(filterCollectorEvents([visit("not a url")], {}, levels).events).toHaveLength(0);
	});

	it("removes key fingerprints for a person narrowed to connections", () => {
		const levels = lookup(TOP, { alice: { network: "connections" } });
		const out = filterCollectorEvents([observation("alice")], {}, levels);
		expect(Object.keys(out.events[0].attrs as object)).not.toContain("shield360.key_fingerprints");
		expect(out.events[0].attrs).toMatchObject({ "process.executable.name": "python" });
	});

	it("applies the organization's level to an old collector that sends more than it allows", () => {
		const levels = lookup({ browsing: "off", network: "off", contentCapture: "full", aiSoftware: "on" }, {});
		const out = filterCollectorEvents([visit("https://x.example"), observation(), usage], { "user.name": "carol" }, levels);
		expect(out.events).toEqual([usage]);
	});
});

// OTLP as the decoder produces it (OTLP/JSON field names).
const str = (key: string, value: string) => ({ key, value: { stringValue: value } });

function traces(user: string) {
	return {
		resourceSpans: [
			{
				resource: { attributes: [str("user.name", user), str("gen_ai.user.name", `${user}@example.com`)] },
				scopeSpans: [
					{
						spans: [
							{ name: "coding_agent.session", spanId: "01", attributes: [str("coding_agent.session.id", "s1"), str("gen_ai.input.messages", "root prompt")] },
							{
								name: "coding_agent.llm.turn",
								spanId: "02",
								parentSpanId: "01",
								attributes: [str("gen_ai.input.messages", "a prompt"), str("gen_ai.output.messages", "a reply"), str("gen_ai.request.model", "claude")],
								events: [{ name: "e", attributes: [str("gen_ai.tool.call.result", "file contents")] }],
							},
							{
								name: "coding_agent.tool.call",
								spanId: "03",
								parentSpanId: "01",
								attributes: [str("gen_ai.tool.call.arguments", "{}"), str(COMMAND_ATTRIBUTE, "x".repeat(1000))],
							},
							{ name: "coding_agent.guard.decision", spanId: "04", parentSpanId: "01", attributes: [str("coding_agent.guard.level", "block")] },
						],
					},
				],
			},
		],
	} as Record<string, unknown>;
}

function spansOf(request: Record<string, unknown>) {
	const rs = (request.resourceSpans as any[])[0];
	return rs.scopeSpans[0].spans as { name: string; attributes: { key: string; value: { stringValue: string } }[]; events?: any[] }[];
}

const keys = (span: { attributes: { key: string }[] }) => span.attributes.map((a) => a.key);

describe("narrowOtlpRequest: coding-agent content", () => {
	it("leaves everything at full", () => {
		const request = traces("bob");
		const summary = narrowOtlpRequest("traces", request, lookup(TOP, {}));
		expect(summary).toEqual({ dropped: 0, narrowed: 0 });
		expect(request).toEqual(traces("bob"));
	});

	it("strips prompt, response and tool bodies at metadata_only, keeping the spans", () => {
		const request = traces("alice");
		narrowOtlpRequest("traces", request, lookup(TOP, { alice: { contentCapture: "metadata_only" } }));
		const spans = spansOf(request);
		expect(spans.map((s) => s.name)).toEqual(["coding_agent.session", "coding_agent.llm.turn", "coding_agent.tool.call", "coding_agent.guard.decision"]);
		expect(keys(spans[0])).not.toContain("gen_ai.input.messages");
		expect(keys(spans[1])).toEqual(["gen_ai.request.model"]);
		expect(spans[1].events?.[0].attributes).toEqual([]);
		expect(keys(spans[2])).not.toContain("gen_ai.tool.call.arguments");
		expect(spans[2].attributes.find((a) => a.key === COMMAND_ATTRIBUTE)?.value.stringValue).toHaveLength(256);
	});

	it("keeps only session bookends and guard decisions at minimal", () => {
		const request = traces("alice");
		const summary = narrowOtlpRequest("traces", request, lookup(TOP, { alice: { contentCapture: "minimal" } }));
		expect(spansOf(request).map((s) => s.name)).toEqual(["coding_agent.session", "coding_agent.guard.decision"]);
		expect(summary.dropped).toBe(2);
		expect(keys(spansOf(request)[0])).not.toContain("gen_ai.input.messages");
	});

	it("matches the person by any identity the resource carries (a git e-mail as well as the account)", () => {
		const request = traces("dave");
		narrowOtlpRequest("traces", request, lookup(TOP, { "dave@example.com": { contentCapture: "metadata_only" } }));
		expect(keys(spansOf(request)[1])).toEqual(["gen_ai.request.model"]);
	});

	it("matches the account a coding-agent hook stamps as coding_agent.os_user", () => {
		const request = traces("someone-else");
		(request.resourceSpans as any[])[0].resource.attributes = [str("coding_agent.os_user", "alice")];
		narrowOtlpRequest("traces", request, lookup(TOP, { alice: { contentCapture: "metadata_only" } }));
		expect(keys(spansOf(request)[1])).toEqual(["gen_ai.request.model"]);
	});

	it("applies the organization's content level to everyone", () => {
		const request = traces("erin");
		narrowOtlpRequest("traces", request, lookup({ ...TOP, contentCapture: "metadata_only" }, {}));
		expect(keys(spansOf(request)[1])).toEqual(["gen_ai.request.model"]);
	});
});

describe("narrowOtlpRequest: collector events sent as log records", () => {
	function logs(user: string, url: string) {
		return {
			resourceLogs: [
				{
					resource: { attributes: [str("user.name", user)] },
					scopeLogs: [
						{
							logRecords: [
								{ body: { stringValue: COLLECTOR_EVENTS.browsingVisit }, attributes: [str("url.full", url), str("shield360.browsing.level", "full")] },
								{ body: { stringValue: COLLECTOR_EVENTS.usage }, attributes: [str("gen_ai.request.model", "claude")] },
							],
						},
					],
				},
			],
		} as Record<string, unknown>;
	}
	const records = (request: Record<string, unknown>) => (request.resourceLogs as any[])[0].scopeLogs[0].logRecords as any[];

	it("drops browsing visits for a person narrowed to off", () => {
		const request = logs("alice", "https://a.example/secret");
		narrowOtlpRequest("logs", request, lookup(TOP, { alice: { browsing: "off" } }));
		expect(records(request).map((r) => r.body.stringValue)).toEqual([COLLECTOR_EVENTS.usage]);
	});

	it("cuts visits to their domain for a person narrowed to domains", () => {
		const request = logs("alice", "https://a.example/secret?x=1");
		narrowOtlpRequest("logs", request, lookup(TOP, { alice: { browsing: "domains" } }));
		expect(records(request)[0].attributes).toEqual([str("url.full", "https://a.example"), str("shield360.browsing.level", "domains")]);
	});

	it("drops a vendor's prompt event body outside full", () => {
		const request = {
			resourceLogs: [
				{
					resource: { attributes: [str("user.name", "alice")] },
					scopeLogs: [{ logRecords: [{ eventName: "claude_code.user_prompt", body: { stringValue: "my prompt" }, attributes: [str("prompt", "my prompt"), str("prompt_length", "9")] }] }],
				},
			],
		} as Record<string, unknown>;
		narrowOtlpRequest("logs", request, lookup(TOP, { alice: { contentCapture: "metadata_only" } }));
		const [record] = records(request);
		expect(record.body).toBeUndefined();
		expect(record.attributes).toEqual([str("prompt_length", "9")]);
	});
});
