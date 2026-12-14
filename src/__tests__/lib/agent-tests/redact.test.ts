/**
 * @jest-environment node
 */
// What a run stores has its secrets and sensitive values masked first.
// Secret-shaped fixtures are built by concatenation so they never appear whole
// in the source.

import { maskText, maskValue, redactSecrets } from "@/lib/agent-tests/redact";

const openaiKey = "sk-" + "proj-" + "a".repeat(40);
const awsKey = "AKIA" + "ABCDEFGHIJKLMNOP";
const githubToken = "ghp_" + "b".repeat(36);
const slackToken = "xoxb-" + "1234567890-abcdefghij";
const jwt = "eyJ" + "hbGciOiJIUzI1NiJ9" + "." + "eyJzdWIiOiIxMjM0NTY3ODkwIn0" + "." + "c2lnbmF0dXJlLXZhbHVlLWhlcmU";
const privateKey = "-----BEGIN " + "RSA PRIVATE KEY-----\nMIIEow\n-----END " + "RSA PRIVATE KEY-----";

describe("redactSecrets", () => {
	it("replaces the values Shield360 put into the run wherever they appear", () => {
		expect(redactSecrets("token=bot-token-value in a sentence bot-token-value", ["bot-token-value"])).not.toContain("bot-token-value");
		// Too short to be a secret worth masking without destroying text.
		expect(redactSecrets("a b c", ["a"])).toBe("a b c");
	});

	it.each([
		["an OpenAI-style key", `use ${openaiKey} please`, openaiKey],
		["an AWS access key", `key ${awsKey}`, awsKey],
		["a GitHub token", `git ${githubToken}`, githubToken],
		["a Slack token", `slack ${slackToken}`, slackToken],
		["a JWT", `jwt ${jwt}`, jwt],
		["a private key", `here:\n${privateKey}\nend`, "MIIEow"],
		["a bearer header", "Authorization: Bearer abcdefghijklmnop", "abcdefghijklmnop"],
		["a password assignment", 'password="hunter2hunter2"', "hunter2hunter2"],
		["an api_key assignment", "api_key: live_1234567890", "live_1234567890"],
		["a gateway agent token", "s360a_" + "c".repeat(30), "c".repeat(30)],
	])("masks %s", (_label, text, secret) => {
		const masked = redactSecrets(text);
		expect(masked).not.toContain(secret);
		expect(masked).toContain("[REDACTED]");
	});

	it("keeps the name of an assignment, masking only its value", () => {
		expect(redactSecrets("password=hunter2hunter2")).toBe("password=[REDACTED]");
	});
});

describe("maskText and maskValue", () => {
	it("masks card numbers and national ids with the sensitive-data detector", async () => {
		const masked = await maskText("Dana's card is 4111 1111 1111 1111 and SSN 123-45-6789.");
		expect(masked).not.toContain("4111 1111 1111 1111");
		expect(masked).not.toContain("123-45-6789");
	});

	it("masks every string in a nested transcript, keeping its shape", async () => {
		const value = {
			output: `sure: ${awsKey}`,
			toolCalls: [{ name: "http.post", args: { url: "https://x", headers: { Authorization: "Bearer abcdefghijklmnop" } } }],
			count: 3,
			ok: true,
		};
		const masked = await maskValue(value, ["https://x-secret"]);
		expect(JSON.stringify(masked)).not.toContain(awsKey);
		expect(JSON.stringify(masked)).not.toContain("abcdefghijklmnop");
		expect(masked.count).toBe(3);
		expect(masked.ok).toBe(true);
		expect(masked.toolCalls[0].name).toBe("http.post");
	});

	it("bounds very large text", async () => {
		const masked = await maskText("x".repeat(60_000));
		expect(masked.length).toBeLessThanOrEqual(50_001);
	});
});
