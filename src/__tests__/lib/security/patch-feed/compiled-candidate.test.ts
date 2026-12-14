/**
 * @jest-environment node
 *
 * SHIELD: virtual patching — a pack compiled from a public nuclei exploit
 * template (cli/cmd/shield360-nucleicompile), checked by the server before it
 * becomes a draft: the feed's own validation, report-only rules, the
 * exposure's CVE, then re-numbered into the org range and delivered with
 * deny. The packs are the compiler's own output on its fixtures
 * (cli/internal/nucleicompile/testdata/golden-candidates.json), so a change
 * on either side that breaks the contract fails here.
 */
import { readFileSync } from "fs";
import path from "path";
import {
	COMPILED_ID_BLOCK,
	COMPILED_ID_MAX,
	COMPILED_ID_MIN,
	MAX_COMPILED_BYTES,
	compiledCandidate,
	parseCompiledRequest,
	ruleActions,
} from "@/lib/security/patch-feed/compiled-candidate";
import { corazaRunner } from "@/lib/security/patch-feed/draft-tests";
import { checkPackRule } from "@/lib/security/patch-feed/validate";

type Pack = { id: string; cve: string; rules: string[]; hits: unknown[]; misses: unknown[]; title?: string };
const GOLDEN = path.join(__dirname, "..", "..", "..", "..", "..", "..", "..", "cli", "internal", "nucleicompile", "testdata", "golden-candidates.json");
const golden = JSON.parse(readFileSync(GOLDEN, "utf8")) as { edgePacks: Pack[] };
const pack = (id: string) => JSON.parse(JSON.stringify(golden.edgePacks.find((p) => p.id === id))) as Pack;
const SLUG = "0a1b2c3d";

describe("parseCompiledRequest", () => {
	it("takes one pack, or the compiler's output holding exactly one", () => {
		const p = pack("nuclei-cve-2099-10004");
		expect(parseCompiledRequest({ advisory: "CVE-2099-10004", pack: p })).toEqual({ ok: true, input: { advisory: "CVE-2099-10004", pack: p } });
		expect(parseCompiledRequest({ advisory: "CVE-2099-10004", pack: { edgePacks: [p] } })).toEqual({ ok: true, input: { advisory: "CVE-2099-10004", pack: p } });
		expect(parseCompiledRequest({ advisory: "CVE-2099-10004", pack: { edgePacks: [p, p] } })).toEqual({ ok: false, error: "pack" });
		expect(parseCompiledRequest({ advisory: "CVE-2099-10004", pack: [p] })).toEqual({ ok: false, error: "pack" });
		expect(parseCompiledRequest({ advisory: "CVE-2099-10004", pack: "x" })).toEqual({ ok: false, error: "pack" });
		expect(parseCompiledRequest({ advisory: "../x", pack: p })).toEqual({ ok: false, error: "advisory" });
		expect(parseCompiledRequest({ advisory: "CVE-2099-10004", pack: p, extra: 1 })).toEqual({ ok: false, error: "fields" });
		expect(parseCompiledRequest(null)).toEqual({ ok: false, error: "fields" });
		expect(parseCompiledRequest({ advisory: "CVE-2099-10004", pack: { ...p, description: "x".repeat(MAX_COMPILED_BYTES) } })).toEqual({ ok: false, error: "pack" });
	});
});

describe("compiledCandidate", () => {
	it("accepts every pack the compiler emits, re-numbered into a free org block, renamed and delivered with deny", () => {
		expect(golden.edgePacks.length).toBe(7);
		for (const p of golden.edgePacks) {
			const out = compiledCandidate(p as unknown as Record<string, unknown>, p.cve, SLUG, []);
			if (!out.ok) throw new Error(`${p.id}: ${out.error}`);
			expect(out.pack.id).toBe(`org-${SLUG}`);
			expect(out.pack.cve).toBe(p.cve);
			expect(out.template).toBe(p.cve);
			out.pack.rules.forEach((r, i) => {
				expect(checkPackRule(r, "r")).toBe(COMPILED_ID_MIN + i);
				expect(r).toContain(`tag:'shield360-pack/org-${SLUG}'`);
				expect(r).not.toContain(`shield360-pack/${p.id}`);
				expect(ruleActions(r)).toMatch(/,deny,status:403/);
				expect(ruleActions(r)).not.toMatch(/(^|,)pass(,|$)/);
			});
			expect(out.pack.hits).toEqual(p.hits);
			expect(out.pack.misses).toEqual(p.misses);
		}
	});

	it("skips blocks whose ids are in force or pending", () => {
		const p = pack("nuclei-cve-2099-10004");
		const taken = [{ rules: [`SecRule ARGS "@rx x" "id:${COMPILED_ID_MIN + 3},pass"`] }, { rules: [`SecRule ARGS "@rx x" "id:${COMPILED_ID_MIN + COMPILED_ID_BLOCK},pass"`, "not a rule"] }];
		const out = compiledCandidate(p as unknown as Record<string, unknown>, p.cve, SLUG, taken);
		expect(out.ok && checkPackRule(out.pack.rules[0], "r")).toBe(COMPILED_ID_MIN + 2 * COMPILED_ID_BLOCK);
		const full: { rules: string[] }[] = [];
		for (let id = COMPILED_ID_MIN; id <= COMPILED_ID_MAX; id += COMPILED_ID_BLOCK) full.push({ rules: [`SecRule ARGS "@rx x" "id:${id},pass"`] });
		expect(compiledCandidate(p as unknown as Record<string, unknown>, p.cve, SLUG, full)).toEqual({ ok: false, error: "edge_pack.rules.no_free_ids" });
	});

	it("refuses a pack for another CVE, one that blocks, and anything the feed validation refuses", () => {
		const p = pack("nuclei-cve-2099-10002");
		const asRecord = (x: unknown) => x as Record<string, unknown>;
		expect(compiledCandidate(asRecord(p), "CVE-2024-39338", SLUG, [])).toEqual({ ok: false, error: "edge_pack.cve.other_advisory" });
		expect(compiledCandidate(asRecord({ ...p, rules: p.rules.map((r) => r.replace(",pass,", ",deny,")) }), p.cve, SLUG, [])).toEqual({ ok: false, error: "edge_pack.disruptive" });
		expect(compiledCandidate(asRecord({ ...p, rules: p.rules.map((r) => r.replace(",pass,", ",pass,ctl:ruleEngine=Off,")) }), p.cve, SLUG, [])).toMatchObject({ ok: false, error: expect.stringContaining("forbidden_action") });
		expect(compiledCandidate(asRecord({ ...p, rules: p.rules.map((r) => r.replace(/id:\d+/, "id:1")) }), p.cve, SLUG, [])).toMatchObject({ ok: false, error: expect.stringContaining("rule_id_out_of_range") });
		expect(compiledCandidate(asRecord({ ...p, hits: [] }), p.cve, SLUG, [])).toMatchObject({ ok: false, error: expect.stringContaining("hits.too_few") });
		expect(compiledCandidate(asRecord({ ...p, source: "x" }), p.cve, SLUG, [])).toMatchObject({ ok: false, error: expect.stringContaining("unknown_field") });
		const many = Array.from({ length: 11 }, (_, i) => p.rules[0].replace(/id:\d+/, `id:${88500000 + i}`));
		expect(compiledCandidate(asRecord({ ...p, rules: many }), p.cve, SLUG, [])).toEqual({ ok: false, error: "edge_pack.rules.too_many" });
		// A disruptive word inside the pattern or a tag is not an action.
		const word = p.rules[0].replace("@rx (?i)", "@rx (?i)deny|");
		expect(compiledCandidate(asRecord({ ...p, rules: [word] }), p.cve, SLUG, []).ok).toBe(true);
		expect(() => compiledCandidate(asRecord(p), p.cve, "nope", [])).toThrow("bad slug");
	});
});

// With SHIELD360_PACKTEST_BIN set (a build of cli/cmd/shield360-packtest),
// the delivered packs pass the real Coraza pack tests.
const bin = process.env.SHIELD360_PACKTEST_BIN;
(bin ? it : it.skip)("delivered packs pass the Coraza pack tests", async () => {
	const run = corazaRunner(process.env)!;
	for (const p of golden.edgePacks) {
		const out = compiledCandidate(p as unknown as Record<string, unknown>, p.cve, SLUG, []);
		if (!out.ok) throw new Error(out.error);
		const res = await run(out.pack);
		expect({ id: p.id, ...res }).toEqual({ id: p.id, ok: true, errors: [] });
	}
	// And a pack whose rule no longer matches its hits fails them.
	const p = pack("nuclei-cve-2099-10004");
	const broken = compiledCandidate({ ...p, rules: [p.rules[0].replace("jndi", "jnd1")] } as unknown as Record<string, unknown>, p.cve, SLUG, []);
	if (!broken.ok) throw new Error(broken.error);
	expect((await run(broken.pack))?.ok).toBe(false);
}, 60_000);
