/**
 * @jest-environment node
 *
 * SHIELD: in-flight evaluation — ingest hands the tap the content of each span
 * grouped by span, with the span's ids and the attributes left once content
 * was taken out, and still drops the content from what is stored.
 */
jest.mock("@/lib/platform/retention/store", () => ({ contentPolicyFor: jest.fn() }));

import { applyContentPolicy } from "@/lib/platform/retention/apply";
import { setInFlightContentTap, type InFlightContent } from "@/lib/platform/retention/in-flight";

const settings = { storeContent: false, storeToolContent: false, storeSensitiveValues: false, storeFreeText: false, storeActions: false, maskPii: true };
const policy = { tenantId: "cfg-1", organisationId: "org-1", settings, contentCapture: "metadata_only" as const };

const request = (traceId: string, spanId: string) => ({
	resourceSpans: [
		{
			resource: { attributes: [{ key: "service.name", value: { stringValue: "checkout" } }] },
			scopeSpans: [
				{
					spans: [
						{
							traceId,
							spanId,
							name: "chat gpt-4o",
							kind: 3,
							startTimeUnixNano: "1700000000000000000",
							status: { code: 2, message: "upstream echoed: my secret prompt" },
							attributes: [
								{ key: "gen_ai.operation.name", value: { stringValue: "chat" } },
								{ key: "gen_ai.request.model", value: { stringValue: "gpt-4o" } },
								{ key: "gen_ai.usage.input_tokens", value: { intValue: "12" } },
								{ key: "gen_ai.input.messages", value: { stringValue: "my secret prompt" } },
								{ key: "gen_ai.output.messages", value: { stringValue: "the answer" } },
							],
							events: [{ name: "gen_ai.content.prompt", attributes: [{ key: "gen_ai.prompt", value: { stringValue: "event prompt" } }] }],
						},
						{ traceId, spanId: "ffffffffffffffff", name: "db", attributes: [{ key: "db.system", value: { stringValue: "pg" } }] },
					],
				},
			],
		},
	],
});

afterEach(() => setInFlightContentTap(null));

it("groups content by span, with hex ids and only non-content attributes", () => {
	const seen: InFlightContent[] = [];
	setInFlightContentTap((c) => {
		seen.push(c);
	});
	const req = request("0123456789abcdef0123456789abcdef", "0123456789abcdef");
	applyContentPolicy("traces", req, policy);
	expect(seen).toHaveLength(1);
	const spans = seen[0].spans!;
	expect(spans).toHaveLength(1); // the span without content is not mentioned
	expect(spans[0]).toMatchObject({
		traceId: "0123456789abcdef0123456789abcdef",
		spanId: "0123456789abcdef",
		name: "chat gpt-4o",
		kind: "3",
		statusCode: "2",
		resourceAttributes: { "service.name": "checkout" },
		attributes: { "gen_ai.operation.name": "chat", "gen_ai.request.model": "gpt-4o", "gen_ai.usage.input_tokens": "12" },
	});
	expect(spans[0].startTime).toMatch(/^2023-11-14 22:13:20\./);
	expect(JSON.stringify(spans[0].attributes)).not.toContain("secret");
	expect(spans[0].content).toEqual(
		expect.arrayContaining([
			{ family: "prompt", key: "gen_ai.input.messages", location: "span", text: "my secret prompt" },
			{ family: "prompt", key: "gen_ai.output.messages", location: "span", text: "the answer" },
			{ family: "prompt", key: "gen_ai.prompt", location: "event", text: "event prompt" },
		])
	);
	// The decoded objects stay with ingest.
	for (const item of seen[0].items) expect(item).not.toHaveProperty("owner");
	// …and the content is still dropped from what is stored.
	expect(JSON.stringify(req)).not.toMatch(/secret prompt|the answer|event prompt/);
});

it("reads base64 ids from decoded protobuf as hex", () => {
	const seen: InFlightContent[] = [];
	setInFlightContentTap((c) => {
		seen.push(c);
	});
	const trace = Buffer.from("0123456789abcdef0123456789abcdef", "hex").toString("base64");
	const span = Buffer.from("0123456789abcdef", "hex").toString("base64");
	applyContentPolicy("traces", request(trace, span), policy);
	expect(seen[0].spans![0]).toMatchObject({ traceId: "0123456789abcdef0123456789abcdef", spanId: "0123456789abcdef" });
});

it("drops the content as before when no tap is registered", () => {
	const req = request("0123456789abcdef0123456789abcdef", "0123456789abcdef");
	applyContentPolicy("traces", req, policy);
	expect(JSON.stringify(req)).not.toContain("secret prompt");
});
