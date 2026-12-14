/**
 * @jest-environment node
 *
 * SHIELD: activity provenance — tokenizing an action. No credential survives
 * in any form but its type and keyed fingerprint: not even three characters
 * of it in a row. Personal data is masked; the result is capped; tokenizing
 * twice changes nothing; and the token format matches the CLI's.
 */
import { credentialToken, MAX_ACTION_LENGTH, tokenizeAction } from "@/lib/platform/provenance/tokenize";

const KEY = "tenant-fingerprint-key";

/** True when any 3 consecutive characters of `secret` appear in `text`. */
function leaks(text: string, secret: string): string | null {
	for (let i = 0; i + 3 <= secret.length; i += 1) {
		const piece = secret.slice(i, i + 3);
		if (text.includes(piece)) return piece;
	}
	return null;
}

// Secrets built from characters that appear nowhere else in their commands.
const CASES: { name: string; secret: string; command: (s: string) => string; kind: string }[] = [
	{ name: "AWS access key id", secret: "AKIAQWXZJKVBNMQWXZJK", command: (s) => `aws configure set aws_access_key_id ${s}`, kind: "cloud_credential" },
	{ name: "AWS secret positional", secret: "Zq9Xw7Vk5Jp3Hm1Gn8Bf6Dc4Yt2Ru0QsLeKoPiMuNy", command: (s) => `aws configure set aws_secret_access_key ${s}`, kind: "password" },
	{ name: "env assignment", secret: "Zq9Xw7Vk5Jp3", command: (s) => `PGPASSWORD=${s} psql -h db.internal -U app ledger`, kind: "password" },
	{ name: "URL password", secret: "Zq9Xw7Vk5Jp3", command: (s) => `psql postgres://app:${s}@db.internal:5432/ledger`, kind: "password" },
	{ name: "bearer header", secret: "Zq9Xw7Vk5Jp3Hm1Gn8Bf6", command: (s) => `curl -H "Authorization: Bearer ${s}" https://api.example.com/v1/items`, kind: "token" },
	{ name: "API key header", secret: "Zq9Xw7Vk5Jp3Hm1G", command: (s) => `curl -H 'X-Api-Key: ${s}' https://api.example.com`, kind: "password" },
	{ name: "query string token", secret: "Zq9Xw7Vk5Jp3Hm1G", command: (s) => `wget "https://files.example.com/a.tgz?token=${s}&x=1"`, kind: "password" },
	{ name: "OpenAI key", secret: "sk-proj-Zq9Xw7Vk5Jp3Hm1Gn8Bf6Dc4Yt2", command: (s) => `export OPENAI=${s}`, kind: "api_key" },
	{ name: "GitHub token", secret: "ghp_Zq9Xw7Vk5Jp3Hm1Gn8Bf6Dc4Yt2Ru0QsLeKoP", command: (s) => `gh auth login --with-token ${s}`, kind: "api_key" },
	{ name: "flag value", secret: "Zq9Xw7Vk5Jp3", command: (s) => `vault login --token ${s}`, kind: "password" },
	{ name: "mysql -p", secret: "Zq9Xw7Vk5Jp3", command: (s) => `mysql -u root -p${s} -h db.internal shop`, kind: "password" },
	{ name: "JWT", secret: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.Zq9Xw7Vk5Jp3Hm1Gn8Bf6Dc4", command: (s) => `http GET api.example.com cookie:${s}`, kind: "token" },
	{ name: "JSON password", secret: "Zq9Xw7Vk5Jp3", command: (s) => `{"user":"svc","password":"${s}"}`, kind: "password" },
	{ name: "PowerShell credential", secret: "Zq9Xw7Vk5Jp3", command: (s) => `$env:AZURE_CLIENT_SECRET="${s}"; az login --service-principal`, kind: "password" },
	{ name: "high-entropy blob", secret: "Zq9Xw7Vk5Jp3Hm1Gn8Bf6Dc4Yt2Ru0QsLe", command: (s) => `deploy --signing ${s}`, kind: "secret" },
	{
		name: "private key",
		secret: "MIIEowIBAAKCAQEAzq9Xw7Vk5Jp3",
		command: (s) => `printf '-----BEGIN RSA PRIVATE KEY-----\n${s}\n-----END RSA PRIVATE KEY-----' > k.pem`,
		kind: "private_key",
	},
];

describe("tokenizeAction", () => {
	it.each(CASES.map((c) => [c.name, c]))("%s: no three characters of the credential survive", (_name, c) => {
		const out = tokenizeAction(c.command(c.secret), KEY);
		expect(leaks(out, c.secret)).toBeNull();
		expect(out).toMatch(new RegExp(`\\[${c.kind}:fp_[0-9a-f]{8}\\]`));
	});

	it("keeps the command readable around the token", () => {
		expect(tokenizeAction("psql postgres://app:Zq9Xw7Vk5Jp3@db.internal:5432/ledger -c 'select 1'", KEY)).toMatch(
			/^psql postgres:\/\/app:\[password:fp_[0-9a-f]{8}\]@db\.internal:5432\/ledger -c 'select 1'$/
		);
		expect(tokenizeAction(`curl -H "Authorization: Bearer Zq9Xw7Vk5Jp3Hm1Gn8Bf6" https://x.example.com`, KEY)).toMatch(/Authorization: Bearer \[token:fp_[0-9a-f]{8}\]/);
	});

	it("gives the same credential the same token, and another key another token", () => {
		const a = tokenizeAction("vault login --token Zq9Xw7Vk5Jp3", KEY);
		expect(tokenizeAction("echo && vault login --token Zq9Xw7Vk5Jp3", KEY)).toContain(a.slice(a.indexOf("[")));
		expect(tokenizeAction("vault login --token Zq9Xw7Vk5Jp3", "another-key")).not.toBe(a);
	});

	it("carries the type alone without a key", () => {
		expect(tokenizeAction("vault login --token Zq9Xw7Vk5Jp3")).toBe("vault login --token [password]");
	});

	it("matches the CLI's token for the same key, kind and value", () => {
		// cli/internal/coding/provenance/tokenize_test.go pins the same value.
		expect(credentialToken("password", "v", "k")).toBe("[password:fp_84eaeb79]");
	});

	it("changes nothing when run again (the platform re-tokenizes what clients send)", () => {
		for (const c of CASES) {
			const once = tokenizeAction(c.command(c.secret), KEY);
			expect(tokenizeAction(once, KEY)).toBe(once);
		}
	});

	it("masks personal data and leaves commit hashes, UUIDs and paths alone", () => {
		const out = tokenizeAction(
			"git commit --author 'Ana <ana.lopez@example.com>' && git show 3f9a0c51d2e7b8a64c1f0e9d8c7b6a5f4e3d2c1b && cat /Users/Ana/Dev/Shield360-app/src/index.ts 7d9f2b1e-4c3a-4e8b-9f0a-1b2c3d4e5f60",
			KEY
		);
		expect(out).not.toContain("ana.lopez@example.com");
		expect(out).toMatch(/Ana <\[email:fp_[0-9a-f]{8}\]>/);
		expect(out).toContain("3f9a0c51d2e7b8a64c1f0e9d8c7b6a5f4e3d2c1b");
		expect(out).toContain("/Users/Ana/Dev/Shield360-app/src/index.ts");
		expect(out).toContain("7d9f2b1e-4c3a-4e8b-9f0a-1b2c3d4e5f60");
	});

	it("caps the result after tokenizing, so a cut never leaves part of a credential", () => {
		const secret = "Zq9Xw7Vk5Jp3Hm1Gn8Bf6Dc4Yt2Ru0QsLe";
		const long = `${"echo hello && ".repeat(80)}deploy --token ${secret}`;
		const out = tokenizeAction(long, KEY);
		expect(out.length).toBeLessThanOrEqual(MAX_ACTION_LENGTH + 1);
		expect(leaks(out, secret)).toBeNull();
	});

	it("returns nothing for nothing", () => {
		expect(tokenizeAction("")).toBe("");
		expect(tokenizeAction(undefined)).toBe("");
		expect(tokenizeAction(42)).toBe("");
	});
});
