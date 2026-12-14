import { previewPack } from "./secrule-preview";
import type { PatchFeedSample, SdkPatchRule } from "./types";

// SHIELD: virtual patching — the tests a drafted patch runs before a person
// may approve it (draft-store.ts). Every hit must match and no miss may.
//
//   edge  with SHIELD360_PACKTEST_BIN set, the pack tests themselves
//         (cli/cmd/shield360-packtest: Coraza, the way Edge loads a pack,
//         and the inspection-time budget), engine "coraza"; otherwise the
//         SecLang preview (secrule-preview.ts), engine "preview", where a
//         rule it cannot read is "unsupported" and never a pass
//   sdk   the rule's match conditions on the same samples, read exactly as
//         the SDKs read them (sdk/typescript/src/rasp/vpatch.ts clauseMatches,
//         sdk/rasp/README.md "Virtual patches")
//
// The samples are the pack's hits and misses: a draft with no Edge pack has
// none, so it has nothing to test and cannot be approved.

export type SampleResult = { kind: "hit" | "miss"; index: number; matched: boolean | null; ok: boolean; unsupported?: string };

export type LayerTests = { ran: boolean; ok: boolean; samples: SampleResult[]; errors: string[] };

export type DraftTests = {
	/** "coraza": the pack tests ran; "preview": the SecLang preview; "none": nothing to test. */
	engine: "coraza" | "preview" | "none";
	edge: LayerTests | null;
	sdk: LayerTests | null;
	/** Every layer drafted passed. */
	passed: boolean;
	ranAt: string;
};

const MAX_TEXT = 64 * 1024;

type VpRequest = { method: string; path: string; query: string; headers: Record<string, string>; cookie: string; body: string };

function vpRequest(s: PatchFeedSample): VpRequest {
	const q = s.path.indexOf("?");
	const headers: Record<string, string> = {};
	for (const [k, v] of Object.entries(s.headers ?? {})) headers[k.toLowerCase()] = v;
	return {
		method: s.method ?? (s.body ? "POST" : "GET"),
		path: q < 0 ? s.path : s.path.slice(0, q),
		query: q < 0 ? "" : s.path.slice(q + 1),
		headers,
		cookie: headers.cookie ?? "",
		body: s.body ?? "",
	};
}

function targetText(req: VpRequest, target: string): string | undefined {
	if (target === "method") return req.method;
	if (target === "path") return req.path;
	if (target === "query") return req.query;
	if (target === "cookie") return req.cookie;
	if (target === "body") return req.body.slice(0, MAX_TEXT);
	if (target === "request") return `${req.path}?${req.query}\n${req.cookie}\n${req.body.slice(0, MAX_TEXT)}`;
	if (target.startsWith("header:")) return req.headers[target.slice(7).toLowerCase()];
	return undefined;
}

type Clause = { target?: unknown; op?: unknown; values?: unknown; value?: unknown; ignoreCase?: unknown };

/** One match condition, as the TypeScript SDK reads it. */
export function clauseMatches(req: VpRequest, c: Clause): boolean {
	if (!c || typeof c.target !== "string") return false;
	const text = targetText(req, c.target);
	if (c.op === "present") return text !== undefined;
	if (text === undefined) return false;
	const values = Array.isArray(c.values) ? c.values.filter((v): v is string => typeof v === "string") : [];
	if (c.op === "equals") return values.some((v) => v.toLowerCase() === text.toLowerCase());
	if (c.op === "contains_any") {
		if (c.ignoreCase === true) {
			const t = text.toLowerCase();
			return values.some((v) => v !== "" && t.includes(v.toLowerCase()));
		}
		return values.some((v) => v !== "" && text.includes(v));
	}
	if (c.op === "regex" && typeof c.value === "string") {
		if (c.value.length > 1024 || /\\[1-9]|\\k<|\(\?<?[=!]/.test(c.value)) return false;
		try {
			return new RegExp(c.value).test(text.slice(0, MAX_TEXT));
		} catch {
			return false;
		}
	}
	return false;
}

/** Whether an SDK rule matches a sample request: every condition (all-of). */
export function sdkRuleMatches(rule: SdkPatchRule | { match?: unknown }, sample: PatchFeedSample): boolean {
	const match = Array.isArray(rule.match) ? (rule.match as Clause[]) : [];
	if (!match.length) return false;
	const req = vpRequest(sample);
	return match.every((c) => clauseMatches(req, c));
}

type Samples = { hits: PatchFeedSample[]; misses: PatchFeedSample[] };

function layerOf(samples: Samples, outcome: (s: PatchFeedSample) => { matched: boolean } | { unsupported: string }): LayerTests {
	const results: SampleResult[] = [];
	const run = (kind: "hit" | "miss", list: PatchFeedSample[]) =>
		list.forEach((s, index) => {
			const o = outcome(s);
			if ("unsupported" in o) results.push({ kind, index, matched: null, ok: false, unsupported: o.unsupported });
			else results.push({ kind, index, matched: o.matched, ok: kind === "hit" ? o.matched : !o.matched });
		});
	run("hit", samples.hits);
	run("miss", samples.misses);
	return { ran: true, ok: results.length > 0 && results.every((r) => r.ok), samples: results, errors: [] };
}

/** The SDK rule on the samples. */
export function testSdkRule(rule: SdkPatchRule | { match?: unknown }, samples: Samples): LayerTests {
	return layerOf(samples, (s) => ({ matched: sdkRuleMatches(rule, s) }));
}

/** The Edge pack on its own samples, with the SecLang preview. */
export function previewEdgePack(rules: string[], samples: Samples): LayerTests {
	return layerOf(samples, (s) => previewPack(rules, s));
}

/** The pack tests' report, or null when they could not run. */
export type CorazaRun = (pack: { id: string; rules: string[]; hits: PatchFeedSample[]; misses: PatchFeedSample[] }) => Promise<{ ok: boolean; errors: string[] } | null>;

/** The pack tests binary, when this server has one (SHIELD360_PACKTEST_BIN); bounded in time and output. */
export function corazaRunner(env: Record<string, string | undefined> = process.env): CorazaRun | null {
	const bin = env.SHIELD360_PACKTEST_BIN?.trim();
	if (!bin) return null;
	return async (pack) => {
		const [{ execFile }, { mkdtemp, writeFile, rm }, { tmpdir }, path] = await Promise.all([import("child_process"), import("fs/promises"), import("os"), import("path")]);
		const dir = await mkdtemp(path.join(tmpdir(), "shield360-draft-"));
		try {
			const file = path.join(dir, "pack.json");
			await writeFile(file, JSON.stringify({ edgePack: pack }), { mode: 0o600 });
			const once = async () => {
				const stdout = await new Promise<string | null>((resolve) => {
					execFile(bin, ["--rounds", "20", file], { encoding: "utf8", timeout: 30_000, maxBuffer: 1024 * 1024, env: { PATH: env.PATH ?? "" } as unknown as NodeJS.ProcessEnv }, (_err: unknown, out: string) => resolve(out.trim() ? out : null));
				});
				if (!stdout) return null;
				const report = JSON.parse(stdout) as { ok?: unknown; packs?: { ok?: unknown; errors?: unknown }[]; combined?: unknown };
				const p = Array.isArray(report.packs) ? report.packs[0] : undefined;
				const errors = [...(Array.isArray(p?.errors) ? p.errors : []), ...(typeof report.combined === "string" && report.combined ? [report.combined] : [])]
					.map((e) => String(e).slice(0, 300))
					.slice(0, 20);
				return { ok: report.ok === true && p?.ok === true, errors };
			};
			// SHIELD: a busy server can push a fast pack over the time budget: a
			// run that failed only on time is tried once more.
			const first = await once();
			if (first && !first.ok && first.errors.length && first.errors.every((e) => e.includes("over the budget"))) return await once();
			return first;
		} catch {
			return null;
		} finally {
			await rm(dir, { recursive: true, force: true }).catch(() => undefined);
		}
	};
}

/** Every test a draft runs. */
export async function runDraftTests(
	draft: { edgePack: { id: string; rules: string[]; hits: PatchFeedSample[]; misses: PatchFeedSample[] } | null; sdkRule: SdkPatchRule | { match?: unknown } | null },
	coraza: CorazaRun | null,
	now = new Date()
): Promise<DraftTests> {
	const samples: Samples | null = draft.edgePack ? { hits: draft.edgePack.hits, misses: draft.edgePack.misses } : null;
	if (!samples) return { engine: "none", edge: null, sdk: null, passed: false, ranAt: now.toISOString() };
	let engine: DraftTests["engine"] = "preview";
	let edge: LayerTests | null = null;
	if (draft.edgePack) {
		const preview = previewEdgePack(draft.edgePack.rules, samples);
		const real = coraza ? await coraza(draft.edgePack) : null;
		if (real) {
			engine = "coraza";
			// The per-sample rows stay the preview's (Coraza's report has none); the verdict is Coraza's.
			edge = { ...preview, ok: real.ok, errors: real.errors };
		} else edge = preview;
	}
	const sdk = draft.sdkRule ? testSdkRule(draft.sdkRule, samples) : null;
	const passed = (!edge || edge.ok) && (!sdk || sdk.ok) && !!(edge || sdk);
	return { engine, edge, sdk, passed, ranAt: now.toISOString() };
}
