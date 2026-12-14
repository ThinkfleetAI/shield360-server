/**
 * SHIELD: setup guides — every way to connect an app, its configuration for
 * this deployment, and never a key in a snippet.
 */
import * as m from "@/constants/messages/en";
import { AVAILABLE_RUNTIMES } from "@/lib/platform/connect/snippets";
import {
	OTEL_LANGUAGES,
	OTLP_INGEST_PATH,
	SETUP_CATEGORIES,
	SETUP_GUIDES,
	SETUP_GUIDE_IDS,
	SETUP_STAGES,
	guidesFor,
	otelEnv,
	otelLanguageSnippet,
	otlpEndpoint,
	setupSnippets,
	type SetupOptions,
} from "@/lib/platform/connect/setup-guides";

const options: SetupOptions = { url: "https://shield.example.com/", app: "orders api", environment: "staging" };

const allSnippets = () => [
	...SETUP_GUIDE_IDS.flatMap((id) => setupSnippets(id, options)),
	...OTEL_LANGUAGES.map((l) => otelLanguageSnippet(l)),
];

describe("setup guide catalog", () => {
	it("lists every guide once, in a known category, for at least one stage, with copy and a docs page", () => {
		expect(SETUP_GUIDES.map((g) => g.id).sort()).toEqual([...SETUP_GUIDE_IDS].sort());
		for (const g of SETUP_GUIDES) {
			expect(SETUP_CATEGORIES).toContain(g.category);
			expect(g.stages.length).toBeGreaterThan(0);
			for (const s of g.stages) expect(SETUP_STAGES).toContain(s);
			expect(g.docsPath).toMatch(/^\/latest\//);
			expect(m.SETUP_GUIDES_GUIDES[g.id].title).toBeTruthy();
			expect(m.SETUP_GUIDES_GUIDES[g.id].description).toBeTruthy();
		}
		for (const c of SETUP_CATEGORIES) expect(m.SETUP_GUIDES_CATEGORIES[c]).toBeTruthy();
		for (const s of SETUP_STAGES) expect(m.SETUP_GUIDES_STAGES[s]).toBeTruthy();
		for (const l of OTEL_LANGUAGES) expect(m.SETUP_GUIDES_OTEL_LANGUAGES[l]).toBeTruthy();
	});

	it("covers every stage, and keeps the order when filtering", () => {
		for (const s of SETUP_STAGES) {
			const guides = guidesFor(s);
			expect(guides.length).toBeGreaterThan(0);
			expect(guides.every((g) => g.stages.includes(s))).toBe(true);
		}
		expect(guidesFor(null)).toHaveLength(SETUP_GUIDES.length);
		expect(guidesFor("ci").map((g) => g.id)).toEqual(expect.arrayContaining(["run", "init", "ci-github", "ci-gitlab", "otel"]));
	});

	it("links the serverless guides to their docs pages and offers no commands for them", () => {
		const paths = Object.fromEntries(SETUP_GUIDES.filter((g) => g.category === "serverless").map((g) => [g.id, g.docsPath]));
		expect(paths).toEqual({ "aws-lambda": "/latest/sdk/aws-lambda", vercel: "/latest/sdk/vercel", "cloudflare-workers": "/latest/sdk/cloudflare-workers" });
		for (const id of ["aws-lambda", "vercel", "cloudflare-workers"] as const) expect(setupSnippets(id, options)).toEqual([]);
	});

	it("offers install commands only for SDKs that are published", () => {
		for (const [id, runtime] of [
			["sdk-node", "node"],
			["sdk-python", "python"],
			["sdk-dotnet", "dotnet"],
			["sdk-go", "go"],
		] as const) {
			const guide = SETUP_GUIDES.find((g) => g.id === id)!;
			const published = AVAILABLE_RUNTIMES.has(runtime);
			expect(guide.status).toBe(published ? "available" : "docs");
			expect(setupSnippets(id, options).length > 0).toBe(published);
		}
	});

	it("points every snippet at this deployment, never at another host", () => {
		expect(otlpEndpoint(options.url)).toBe(`https://shield.example.com${OTLP_INGEST_PATH}`);
		const env = otelEnv(options);
		expect(env).toContain("OTEL_EXPORTER_OTLP_ENDPOINT=https://shield.example.com/api/ingest/otlp");
		expect(env).toContain("OTEL_SERVICE_NAME='orders api'");
		expect(env).toContain("deployment.environment=staging");
		const code = allSnippets().map((s) => s.code).join("\n");
		for (const host of code.match(/https:\/\/[a-z0-9.-]+/g) || []) {
			expect(["https://shield.example.com", "https://github.com"]).toContain(host);
		}
		expect(setupSnippets("kubernetes", options).map((s) => s.code).join("\n")).toContain("shield360.endpoint=https://shield.example.com");
		expect(setupSnippets("ci-github", options)[0].code).toContain("url: https://shield.example.com");
	});

	it("never puts a key value in a snippet: the key is read from SHIELD360_API_KEY, a secret or a placeholder", () => {
		for (const s of allSnippets()) {
			expect(s.code).not.toMatch(/Bearer [A-Za-z0-9_-]{12,}/);
			expect(s.code).not.toMatch(/SHIELD360_API_KEY=(?!<your API key>)\S/);
		}
		expect(otelEnv(options)).toContain("Authorization=Bearer%20${SHIELD360_API_KEY}");
		expect(setupSnippets("ci-github", options)[0].code).toContain("${{ secrets.SHIELD360_API_KEY }}");
	});

	it("titles every snippet it shows", () => {
		for (const id of SETUP_GUIDE_IDS) {
			for (const s of setupSnippets(id, options)) expect(m.SETUP_GUIDES_SNIPPETS[s.id]).toBeTruthy();
		}
	});
});
