/** @jest-environment node */
// SHIELD: trust center — only a person passes the form's Bot Check, and no site means no form.
const mockSiteverify = jest.fn();
jest.mock("@/lib/platform/bot-check/verify", () => ({ siteverify: (...a: unknown[]) => mockSiteverify(...a) }));

import { BOT_CHECK_PUBLIC_PREFIX, BOT_CHECK_SECRET_PREFIX } from "@/lib/platform/bot-check/types";
import { verifyTrustBotCheck } from "@/lib/trust/bot-check";

const env = { SHIELD360_TRUST_BOT_CHECK_SITE_KEY: BOT_CHECK_PUBLIC_PREFIX + "a".repeat(32), SHIELD360_TRUST_BOT_CHECK_SECRET: BOT_CHECK_SECRET_PREFIX + "b".repeat(43) };
const answer = (success: boolean, verdict: string, codes: string[] = [], status = 200) => ({ status, body: { success, verdict, "error-codes": codes, challenge_ts: "", hostname: "", agent: null } });

beforeEach(() => jest.clearAllMocks());

describe("verifyTrustBotCheck", () => {
	it("is unavailable without a configured site, and never asks", async () => {
		expect(await verifyTrustBotCheck("token", "1.2.3.4", {})).toBe("unavailable");
		expect(mockSiteverify).not.toHaveBeenCalled();
	});

	it("fails without a token", async () => {
		expect(await verifyTrustBotCheck(null, null, env)).toBe("fail");
		expect(mockSiteverify).not.toHaveBeenCalled();
	});

	it("passes a person and refuses a bot, an unknown verdict and an agent", async () => {
		mockSiteverify.mockResolvedValueOnce(answer(true, "human"));
		expect(await verifyTrustBotCheck("t", "1.2.3.4", env)).toBe("pass");
		expect(mockSiteverify.mock.calls[0][0]).toEqual({ secret: env.SHIELD360_TRUST_BOT_CHECK_SECRET, response: "t", remoteip: "1.2.3.4" });
		mockSiteverify.mockResolvedValueOnce(answer(true, "likely_bot"));
		expect(await verifyTrustBotCheck("t", null, env)).toBe("fail");
		mockSiteverify.mockResolvedValueOnce(answer(true, "unknown"));
		expect(await verifyTrustBotCheck("t", null, env)).toBe("fail");
		mockSiteverify.mockResolvedValueOnce(answer(true, "verified_agent"));
		expect(await verifyTrustBotCheck("t", null, env)).toBe("fail");
		mockSiteverify.mockResolvedValueOnce(answer(false, "unknown", ["timeout-or-duplicate"]));
		expect(await verifyTrustBotCheck("t", null, env)).toBe("fail");
	});

	it("reports a fault, a rate limit or a refused secret as unavailable, not as the visitor's failure", async () => {
		mockSiteverify.mockResolvedValueOnce(answer(false, "unknown", ["internal-error"], 429));
		expect(await verifyTrustBotCheck("t", null, env)).toBe("unavailable");
		mockSiteverify.mockResolvedValueOnce(answer(false, "unknown", ["invalid-input-secret"]));
		expect(await verifyTrustBotCheck("t", null, env)).toBe("unavailable");
	});
});
