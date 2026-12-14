/**
 * @jest-environment node
 */

// SHIELD: runtime security — the Tetragon baseline policies customers apply
// from GET /api/downloads/tetragon-policies and read in the docs page must be
// exactly the files in deploy/tetragon/policies.

import { readdirSync, readFileSync } from "fs";
import { join } from "path";
import { parseAllDocuments } from "yaml";
import { GET } from "@/app/api/downloads/tetragon-policies/route";
import { ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN } from "@/constants/route";
import { API_MODULE_ROUTES } from "@/lib/modules/routes";
import { TETRAGON_POLICIES, tetragonPolicyBundle } from "@/lib/platform/runtime-security/tetragon-policies";

const REPO = join(process.cwd(), "..", "..");
const POLICY_DIR = join(REPO, "deploy", "tetragon", "policies");
const DOCS_PAGE = join(REPO, "docs", "latest", "shield360", "runtime-security-tetragon.mdx");

const get = (query = "", headers: Record<string, string> = {}) =>
	GET(new Request(`http://internal/api/downloads/tetragon-policies${query}`, { headers }));

describe("embedded Tetragon policies", () => {
	it("are the files in deploy/tetragon/policies, byte for byte", () => {
		const files = readdirSync(POLICY_DIR).filter((f) => f.endsWith(".yaml")).sort();
		expect(TETRAGON_POLICIES.map((p) => p.file).sort()).toEqual(files);
		for (const policy of TETRAGON_POLICIES) {
			expect(policy.yaml).toBe(readFileSync(join(POLICY_DIR, policy.file), "utf8"));
		}
	});

	it("are each shown in full in the docs page, for review before applying", () => {
		const page = readFileSync(DOCS_PAGE, "utf8");
		// The page indents the blocks inside a list item; compare without it.
		const flat = page.split("\n").map((l) => l.replace(/^ {3}/, "")).join("\n");
		for (const policy of TETRAGON_POLICIES) {
			expect(flat).toContain(policy.yaml.trimEnd());
			expect(page).toContain(`<Accordion title="${policy.name}">`);
		}
		expect(page).toContain("kubectl apply -f https://app.shield360.ai/api/downloads/tetragon-policies");
		expect(page).not.toMatch(/deploy\/tetragon|deploy\/operator/);
	});

	it("bundle into one stream of valid TracingPolicies named as listed", () => {
		const docs = parseAllDocuments(tetragonPolicyBundle());
		expect(docs.every((d) => d.errors.length === 0)).toBe(true);
		const parsed = docs.map((d) => d.toJS());
		expect(parsed.map((d) => d.kind)).toEqual(["TracingPolicy", "TracingPolicy", "TracingPolicy"]);
		expect(parsed.map((d) => d.metadata.name)).toEqual(TETRAGON_POLICIES.map((p) => p.name));
	});
});

describe("GET /api/downloads/tetragon-policies", () => {
	it("is public: no session, no API key, no module gate", () => {
		expect(ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN).toContain("/api/downloads/tetragon-policies");
		expect(API_MODULE_ROUTES).toContainEqual({ path: "/api/downloads", module: "core" });
	});

	it("serves every policy as cacheable YAML", async () => {
		const res = await get();
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("application/yaml; charset=utf-8");
		expect(res.headers.get("cache-control")).toBe("public, max-age=3600");
		expect(res.headers.get("etag")).toMatch(/^"[0-9a-f]{32}"$/);
		expect(await res.text()).toBe(tetragonPolicyBundle());
	});

	it("answers 304 to a matching If-None-Match", async () => {
		const etag = (await get()).headers.get("etag") as string;
		const res = await get("", { "if-none-match": etag });
		expect(res.status).toBe(304);
	});

	it("serves only the named policies", async () => {
		const res = await get("?policy=shield360-privilege-escalation, shield360-sensitive-files");
		expect(res.status).toBe(200);
		const names = parseAllDocuments(await res.text()).map((d) => d.toJS().metadata.name);
		// Always in the fixed order, whatever order they were asked in.
		expect(names).toEqual(["shield360-sensitive-files", "shield360-privilege-escalation"]);
	});

	it.each(["", ",", "shield360-unknown", "shield360-sensitive-files,../etc/passwd", "x".repeat(300)])(
		"refuses policy=%j with 400 rather than an empty apply",
		async (value) => {
			const res = await get(`?policy=${encodeURIComponent(value)}`);
			expect(res.status).toBe(400);
			expect((await res.json()).err).toEqual(expect.any(String));
		}
	);
});
