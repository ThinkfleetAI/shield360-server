jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn() }));

import { createOpengroundEvaluation } from "@/lib/platform/openground-clickhouse";
import { dataCollector } from "@/lib/platform/common";

const KEY = "sk-proj-abcdefghijklmnopqrstuvwxyz0123";

describe("Openground storage", () => {
	it("keeps the person's prompt and the responses, with secrets scrubbed", async () => {
		(dataCollector as jest.Mock)
			.mockResolvedValueOnce({ data: { query_id: "q1" } })
			.mockResolvedValueOnce({ data: [{ id: "og-1" }] })
			.mockResolvedValueOnce({ data: {} });
		await createOpengroundEvaluation(
			{
				prompt: `Summarize this, my key is ${KEY}`,
				promptSource: "custom",
				promptVariables: { key: KEY },
				providers: [
					{
						provider: "openai",
						model: "gpt-4o",
						config: {},
						response: `You said ${KEY}`,
						error: "",
						cost: 0,
						promptTokens: 1,
						completionTokens: 1,
						totalTokens: 2,
						responseTime: 1,
						finishReason: "stop",
						providerResponse: { echo: KEY },
					},
				],
			},
			"user-1",
			"cfg-1"
		);
		const evaluation = (dataCollector as jest.Mock).mock.calls[0][0].values[0];
		const providers = (dataCollector as jest.Mock).mock.calls[2][0].values[0];
		expect(evaluation.prompt).toBe("Summarize this, my key is [REDACTED]");
		expect(JSON.stringify([evaluation, providers])).not.toContain(KEY);
		expect(providers.response).toBe("You said [REDACTED]");
		expect(JSON.parse(providers.provider_response)).toEqual({ echo: "[REDACTED]" });
	});
});
