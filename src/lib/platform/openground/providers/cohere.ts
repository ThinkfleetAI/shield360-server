import { MISSING_PROVIDER_API_KEY } from "@/constants/messages/en";
import Shield360Helper from "@/helpers/server/shield360";
import { Cohere, CohereClient } from "cohere-ai";
import { omit } from "lodash";

export interface CohereProviderEvaluation {
	prompt: string;
	type: "chat";
	token?: string;
	model: string;
	temperature: number;
	p: number;
}

export default class CohereProvider {
	private static async chatCompletion(params: any) {
		// SHIELD: no key, no call; the SDK would otherwise use the server's own.
		if (!params.token) throw new Error(MISSING_PROVIDER_API_KEY);
		const cohere = new CohereClient({
			token: params.token,
		});

		const [err, updatedParams] = await this.transformParams(params);
		if (err) throw new Error(err);

		return await cohere.chat(omit(updatedParams, ["token"]) as any);
	}

	private static async transformParams(params: CohereProviderEvaluation) {
		const updatedParams: any = {};
		updatedParams.token = params.token;
		updatedParams.message = params.prompt;
		updatedParams.stream = false;
		updatedParams.promptTruncation = Cohere.ChatRequestPromptTruncation.Off;
		updatedParams.temperature = params.temperature;
		updatedParams.model = params.model;
		updatedParams.p = params.p;

		return [null, updatedParams];
	}

	static async evaluate(params: CohereProviderEvaluation) {
		switch (params.type) {
			case "chat":
				const start = performance.now();
				const response = await this.chatCompletion(params);
				const end = performance.now();
				const updatedResponse: any = response;
				updatedResponse.evaluationData = {
					cost: Shield360Helper.getChatModelCost(
						params.model,
						response.meta?.billedUnits?.inputTokens || 0,
						response.meta?.billedUnits?.outputTokens || 0
					),
					promptTokens: response.meta?.billedUnits?.inputTokens || 0,
					completionTokens: response.meta?.billedUnits?.outputTokens || 0,
					responseTime: ((end - start) / 1000).toFixed(4),
					model: params.model,
					prompt: params.prompt,
					// @ts-expect-error Type key not defined
					response: response.chatHistory?.[1]?.message || "",
				};
				return updatedResponse;
			default:
				throw new Error("No supported operation");
		}
	}
}
