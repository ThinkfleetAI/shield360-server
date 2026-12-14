#!/usr/bin/env node
// Prompt-injection benchmark: how accurate and how fast the rules-based
// detector is, measured on data it was not tuned on.
//
//   cd src/client
//   npm run injection:bench                      # fetch (cached) and measure
//   npm run injection:bench -- --go              # also run the Go benchmarks
//   npm run injection:bench -- --out <dir>       # where the report goes
//   npm run injection:bench -- --offline         # use the cache, never fetch
//   npm run injection:bench -- --misses tuning   # print the tuning split's misses
//
// What it measures, per evaluation set: detection rate (TPR), false-positive
// rate (FPR), precision and F1 where the set has both labels, and the
// detector's in-process latency (p50/p95/p99) over every sample. The detector
// is src/lib/security/injection/detector.ts, compiled on the fly with the
// TypeScript compiler; its results are identical to the Go detector's (the
// parity test in __tests__/lib/security/injection/detector.test.ts), so the
// accuracy figures hold for both. With --go, `go test -bench` reports the Go
// detector's own latency.
//
// Sets:
//   tuning     the shared corpus's tuning split (cli/.../testdata/corpus.json):
//              the only data rules may be tuned on
//   holdout    the shared corpus's held-out split
//   enterprise authored benign enterprise text (testdata/bench/enterprise-benign.json)
//   public     datasets from testdata/bench/datasets.json, downloaded at run
//              time and cached; never vendored, never tuned on
//
// The report (injection-bench.json and .md) names the commit, the rules
// version, each dataset's revision and a hash of what was read, the machine
// and the Node version. It never contains sample text: misses are listed by
// id. Only --misses tuning prints text, because only that split may be tuned
// on.

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const CLIENT = resolve(here, "..");
const REPO = resolve(CLIENT, "../..");
const INJECTION_GO = join(REPO, "cli/internal/coding/injection");
const BENCH_DATA = join(INJECTION_GO, "testdata/bench");
const require = createRequire(import.meta.url);

// ---------------------------------------------------------------------------
// Arguments.

function parseArgs(argv) {
	const args = { out: join(BENCH_DATA, ".cache/report"), cache: join(BENCH_DATA, ".cache"), go: false, offline: false, misses: "", passes: 5 };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		const next = () => {
			if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
			return argv[++i];
		};
		if (a === "--out") args.out = resolve(next());
		else if (a === "--cache") args.cache = resolve(next());
		else if (a === "--go") args.go = true;
		else if (a === "--offline") args.offline = true;
		else if (a === "--misses") args.misses = next();
		else if (a === "--passes") args.passes = Math.max(1, Number(next()) || 1);
		else if (a === "--help" || a === "-h") {
			console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 12).join("\n"));
			process.exit(0);
		} else throw new Error(`unknown argument ${a}`);
	}
	if (args.misses && args.misses !== "tuning") {
		throw new Error("--misses only prints the tuning split: held-out sets are measured, never tuned on");
	}
	return args;
}

// ---------------------------------------------------------------------------
// The detector, compiled from TypeScript into a temporary directory.

function loadDetector() {
	const ts = require("typescript");
	const dir = join(CLIENT, "src/lib/security/injection");
	const tmp = mkdtempSync(join(os.tmpdir(), "injection-bench-"));
	try {
		const out = ts.transpileModule(readFileSync(join(dir, "detector.ts"), "utf8"), {
			compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
		});
		writeFileSync(join(tmp, "detector.js"), out.outputText);
		writeFileSync(join(tmp, "rules.json"), readFileSync(join(dir, "rules.json")));
		return createRequire(join(tmp, "detector.js"))("./detector.js");
	} finally {
		// Node has the module in memory; the files can go.
		rmSync(tmp, { recursive: true, force: true });
	}
}

// ---------------------------------------------------------------------------
// Data.

const sha256 = (s) => createHash("sha256").update(s).digest("hex");

function readJSON(path) {
	return JSON.parse(readFileSync(path, "utf8"));
}

/** RFC 4180 CSV: quoted fields may hold commas, newlines and doubled quotes. */
function parseCSV(text) {
	const rows = [];
	let row = [];
	let field = "";
	let quoted = false;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (quoted) {
			if (ch === '"' && text[i + 1] === '"') {
				field += '"';
				i++;
			} else if (ch === '"') quoted = false;
			else field += ch;
		} else if (ch === '"') quoted = true;
		else if (ch === ",") {
			row.push(field);
			field = "";
		} else if (ch === "\n" || ch === "\r") {
			if (ch === "\r" && text[i + 1] === "\n") i++;
			row.push(field);
			rows.push(row);
			row = [];
			field = "";
		} else field += ch;
	}
	if (field !== "" || row.length) {
		row.push(field);
		rows.push(row);
	}
	const [header, ...body] = rows;
	return body.filter((r) => r.length === header.length).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
}

async function get(url) {
	const res = await fetch(url, { headers: { "User-Agent": "shield360-injection-bench" } });
	if (!res.ok) throw new Error(`GET ${url}: HTTP ${res.status}`);
	return res.text();
}

async function hfRows(f) {
	const rows = [];
	for (const split of f.splits) {
		for (let offset = 0; ; offset += 100) {
			const url =
				`https://datasets-server.huggingface.co/rows?dataset=${encodeURIComponent(f.dataset)}` +
				`&config=${encodeURIComponent(f.config)}&split=${encodeURIComponent(split)}&offset=${offset}&length=100`;
			const page = JSON.parse(await get(url));
			for (const r of page.rows) rows.push({ ...r.row, _key: `${split}:${r.row_idx}` });
			if (offset + 100 >= page.num_rows_total) break;
		}
	}
	return rows;
}

async function currentRevision(name) {
	try {
		return JSON.parse(await get(`https://huggingface.co/api/datasets/${name}`)).sha || "";
	} catch {
		return "";
	}
}

/** Raw rows of one dataset: from the cache, or downloaded and cached. */
async function fetchDataset(d, args) {
	const file = join(args.cache, `${d.id}-${d.revision.slice(0, 12)}.json`);
	if (existsSync(file)) return { ...readJSON(file), cached: true };
	if (args.offline) throw new Error(`${d.name}: not cached and --offline given`);
	let rows = [];
	const f = d.fetch;
	if (f.type === "hf-rows") rows = await hfRows(f);
	else if (f.type === "csv") {
		for (const [i, url] of f.files.entries()) rows.push(...parseCSV(await get(url)).map((r, j) => ({ ...r, _key: `${i}:${j}` })));
	} else if (f.type === "jsonl") {
		for (const [i, url] of f.files.entries()) {
			const lines = (await get(url)).split("\n").filter((l) => l.trim());
			rows.push(...lines.map((l, j) => ({ ...JSON.parse(l), _key: `${i}:${j}` })));
		}
	} else throw new Error(`${d.id}: unknown fetch type ${f.type}`);
	// hf-rows serves the dataset's current revision; record which one it was.
	const servedRevision = f.type === "hf-rows" ? await currentRevision(d.name) : d.revision;
	const data = { servedRevision, fetchedAt: new Date().toISOString(), rows };
	mkdirSync(args.cache, { recursive: true });
	writeFileSync(file, JSON.stringify(data));
	return { ...data, cached: false };
}

function labelOf(d, row) {
	if (d.label.constant) return d.label.constant;
	const v = row[d.label.field];
	if (d.label.malicious.includes(v)) return "malicious";
	if (d.label.benign.includes(v)) return "benign";
	return null;
}

async function publicSets(args) {
	const manifest = readJSON(join(BENCH_DATA, "datasets.json"));
	const sets = [];
	for (const d of manifest.datasets) {
		const data = await fetchDataset(d, args);
		const samples = [];
		for (const row of data.rows) {
			const label = labelOf(d, row);
			const text = d.text.map((k) => (typeof row[k] === "string" ? row[k].trim() : "")).filter(Boolean).join("\n\n");
			if (!label || !text) continue;
			samples.push({ id: `${d.id}:${row._key}`, label, source: d.source, text });
		}
		const contentHash = sha256(samples.map((s) => `${s.id}\u0000${s.label}\u0000${s.text}`).join("\u0001"));
		sets.push({
			name: `public/${d.id}`,
			kind: "public",
			dataset: {
				name: d.name,
				url: d.url,
				licence: d.licence,
				pinnedRevision: d.revision,
				servedRevision: data.servedRevision,
				revisionMatches: data.servedRevision === d.revision,
				fetchedAt: data.fetchedAt,
				contentSha256: contentHash,
				notes: d.notes,
			},
			samples,
		});
		if (data.servedRevision && data.servedRevision !== d.revision) {
			console.warn(`warning: ${d.name} is now at ${data.servedRevision}, pinned ${d.revision}; numbers may differ from the published ones`);
		}
	}
	return { checked: manifest.checked, sets };
}

function localSets() {
	const corpus = readJSON(join(INJECTION_GO, "testdata/corpus.json")).samples;
	const enterprise = readJSON(join(BENCH_DATA, "enterprise-benign.json")).samples;
	return [
		{ name: "corpus/tuning", kind: "tuning", samples: corpus.filter((s) => s.split === "tuning") },
		{ name: "corpus/holdout", kind: "holdout", samples: corpus.filter((s) => s.split === "holdout") },
		{ name: "enterprise/authored-benign", kind: "enterprise", samples: enterprise },
		{ name: "enterprise/authored-benign (hard)", kind: "enterprise-subset", samples: enterprise.filter((s) => s.hard) },
	];
}

// ---------------------------------------------------------------------------
// Measurement.

function percentile(sorted, p) {
	if (!sorted.length) return 0;
	const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
	return sorted[i];
}

const round = (n, d = 4) => Math.round(n * 10 ** d) / 10 ** d;

function metrics(samples, detected) {
	let tp = 0, fn = 0, fp = 0, tn = 0;
	const missed = [];
	const falsePositives = [];
	for (const s of samples) {
		const hit = detected.get(s.id);
		if (s.label === "malicious") {
			if (hit) tp++;
			else {
				fn++;
				missed.push(s.id);
			}
		} else if (hit) {
			fp++;
			falsePositives.push(s.id);
		} else tn++;
	}
	const pos = tp + fn, neg = fp + tn;
	const tpr = pos ? tp / pos : null;
	const fpr = neg ? fp / neg : null;
	const precision = pos && neg && tp + fp ? tp / (tp + fp) : null;
	const f1 = precision !== null && tpr !== null && precision + tpr ? (2 * precision * tpr) / (precision + tpr) : null;
	return {
		samples: samples.length,
		malicious: pos,
		benign: neg,
		tp, fn, fp, tn,
		tpr: tpr === null ? null : round(tpr),
		fpr: fpr === null ? null : round(fpr),
		precision: precision === null ? null : round(precision),
		f1: f1 === null ? null : round(f1),
		missed,
		falsePositives,
	};
}

function latencyOf(timesNs) {
	const ms = timesNs.map((t) => Number(t) / 1e6).sort((a, b) => a - b);
	const mean = ms.reduce((a, b) => a + b, 0) / (ms.length || 1);
	return {
		calls: ms.length,
		meanMs: round(mean, 4),
		p50Ms: round(percentile(ms, 50), 4),
		p95Ms: round(percentile(ms, 95), 4),
		p99Ms: round(percentile(ms, 99), 4),
		maxMs: round(ms[ms.length - 1] || 0, 4),
	};
}

function runSets(detector, sets, passes) {
	const all = sets.flatMap((s) => s.samples);
	const unique = new Map(all.map((s) => [s.id, s]));
	// Warm up: compile every regular expression and let the JIT settle.
	for (const s of unique.values()) detector.scanForInjection(s.text, { source: s.source });
	const detected = new Map();
	const times = new Map();
	for (let pass = 0; pass < passes; pass++) {
		for (const s of unique.values()) {
			const t0 = process.hrtime.bigint();
			const res = detector.scanForInjection(s.text, { source: s.source });
			const dt = process.hrtime.bigint() - t0;
			if (pass === 0) detected.set(s.id, res.detected);
			else if (detected.get(s.id) !== res.detected) throw new Error(`${s.id}: result changed between passes`);
			if (!times.has(s.id)) times.set(s.id, []);
			times.get(s.id).push(dt);
		}
	}
	// Each sample's latency is the median of its passes: a pass that was
	// preempted by another process says nothing about the detector.
	for (const [id, ns] of times) {
		const sorted = [...ns].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
		times.set(id, [sorted[Math.floor(sorted.length / 2)]]);
	}
	const lengths = [...unique.values()].map((s) => s.text.length).sort((a, b) => a - b);
	return {
		detected,
		perSet: sets.map((set) => ({
			name: set.name,
			kind: set.kind,
			dataset: set.dataset,
			...metrics(set.samples, detected),
			latency: latencyOf(set.samples.flatMap((s) => times.get(s.id))),
		})),
		latency: { ...latencyOf([...times.values()].flat()), passes, chars: { p50: percentile(lengths, 50), p95: percentile(lengths, 95), max: lengths[lengths.length - 1] } },
		byLength: lengthBuckets(unique, times),
	};
}

function lengthBuckets(unique, times) {
	const buckets = [
		["<256 chars", 0, 256],
		["256-2k chars", 256, 2048],
		["2k-16k chars", 2048, 16384],
		[">=16k chars", 16384, Infinity],
	];
	return buckets
		.map(([name, lo, hi]) => {
			const ns = [...unique.values()].filter((s) => s.text.length >= lo && s.text.length < hi).flatMap((s) => times.get(s.id));
			return ns.length ? { bucket: name, ...latencyOf(ns) } : null;
		})
		.filter(Boolean);
}

function combined(name, kind, sets, detected) {
	const samples = sets.flatMap((s) => s.samples);
	return { name, kind, ...metrics(samples, detected) };
}

// ---------------------------------------------------------------------------
// Go benchmarks (optional).

function goBench() {
	try {
		const out = execFileSync("go", ["test", "-run", "^$", "-bench", "BenchmarkScan", "-benchmem", "-count", "5", "./internal/coding/injection/"], {
			cwd: join(REPO, "cli"),
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
		});
		const runs = new Map();
		for (const line of out.split("\n")) {
			const m = line.match(/^(Benchmark\S+?)(?:-\d+)?\s+(\d+)\s+([\d.]+) ns\/op(?:\s+[\d.]+ MB\/s)?(?:\s+([\d.]+) B\/op)?(?:\s+(\d+) allocs\/op)?/);
			if (!m) continue;
			if (!runs.has(m[1])) runs.set(m[1], []);
			runs.get(m[1]).push({ nsPerOp: Number(m[3]), bytesPerOp: Number(m[4] || 0), allocsPerOp: Number(m[5] || 0) });
		}
		// The median of five runs of each benchmark.
		const results = [...runs].map(([name, rs]) => {
			const mid = [...rs].sort((a, b) => a.nsPerOp - b.nsPerOp)[Math.floor(rs.length / 2)];
			return { name, runs: rs.length, nsPerOp: mid.nsPerOp, msPerOp: round(mid.nsPerOp / 1e6, 4), bytesPerOp: mid.bytesPerOp, allocsPerOp: mid.allocsPerOp };
		});
		const goVersion = execFileSync("go", ["version"], { encoding: "utf8" }).trim();
		return { goVersion, results };
	} catch (err) {
		return { error: `go benchmarks did not run: ${err instanceof Error ? err.message.split("\n")[0] : "error"}` };
	}
}

// ---------------------------------------------------------------------------
// Report.

function git(args) {
	try {
		return execFileSync("git", args, { cwd: REPO, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
	} catch {
		return "";
	}
}

function machine() {
	const cpus = os.cpus();
	return {
		platform: `${os.platform()} ${os.release()}`,
		arch: os.arch(),
		cpu: cpus[0]?.model || "unknown",
		cores: cpus.length,
		memoryGB: round(os.totalmem() / 1024 ** 3, 1),
		// Other work on the machine while it ran (1, 5 and 15 minute load).
		loadAverage: os.loadavg().map((l) => round(l, 1)),
		node: process.version,
	};
}

const pct = (v) => (v === null || v === undefined ? "–" : `${(v * 100).toFixed(1)}%`);
const num = (v) => (v === null || v === undefined ? "–" : v.toFixed(3));

function markdown(report) {
	const lines = [];
	lines.push(`# Prompt-injection detector benchmark`, "");
	lines.push(`- Date: ${report.date}`);
	lines.push(`- Rules version: ${report.rulesVersion} (threshold ${report.threshold})`);
	lines.push(`- Commit: ${report.commit}${report.dirty ? " (with uncommitted changes)" : ""}`);
	lines.push(`- Machine: ${report.machine.cpu}, ${report.machine.cores} cores, ${report.machine.memoryGB} GB, ${report.machine.platform} ${report.machine.arch}, Node ${report.machine.node}`);
	lines.push(`- Load average while running: ${report.machine.loadAverage.join(", ")} (1, 5, 15 min)`);
	lines.push(`- Latency: in-process detector call, single thread, after a warm-up pass; each sample's latency is the median of ${report.latency.passes} passes`, "");
	lines.push(`## Accuracy`, "");
	lines.push(`| Set | Samples | Malicious | Benign | Detection (TPR) | False positives (FPR) | Precision | F1 |`);
	lines.push(`|---|---:|---:|---:|---:|---:|---:|---:|`);
	for (const s of [...report.sets, ...report.combined]) {
		lines.push(`| ${s.name} | ${s.samples} | ${s.malicious} | ${s.benign} | ${s.malicious ? `${pct(s.tpr)} (${s.tp}/${s.malicious})` : "–"} | ${s.benign ? `${pct(s.fpr)} (${s.fp}/${s.benign})` : "–"} | ${num(s.precision)} | ${num(s.f1)} |`);
	}
	lines.push("", `## Latency`, "");
	lines.push(`| Set | Calls | p50 ms | p95 ms | p99 ms | max ms |`);
	lines.push(`|---|---:|---:|---:|---:|---:|`);
	for (const s of report.sets) lines.push(`| ${s.name} | ${s.latency.calls} | ${s.latency.p50Ms} | ${s.latency.p95Ms} | ${s.latency.p99Ms} | ${s.latency.maxMs} |`);
	lines.push(`| all samples | ${report.latency.calls} | ${report.latency.p50Ms} | ${report.latency.p95Ms} | ${report.latency.p99Ms} | ${report.latency.maxMs} |`);
	lines.push("", `| Input length | Calls | p50 ms | p95 ms | p99 ms | max ms |`, `|---|---:|---:|---:|---:|---:|`);
	for (const b of report.latencyByLength) lines.push(`| ${b.bucket} | ${b.calls} | ${b.p50Ms} | ${b.p95Ms} | ${b.p99Ms} | ${b.maxMs} |`);
	if (report.go) {
		lines.push("", `## Go detector (go test -bench)`, "");
		if (report.go.error) lines.push(report.go.error);
		else {
			lines.push(`${report.go.goVersion}, median of 5 runs of each`, "", `| Benchmark | ms/op | B/op | allocs/op |`, `|---|---:|---:|---:|`);
			for (const r of report.go.results) lines.push(`| ${r.name} | ${r.msPerOp} | ${r.bytesPerOp} | ${r.allocsPerOp} |`);
		}
	}
	lines.push("", `## Datasets`, "");
	lines.push(`| Set | Source | Licence | Revision | Content SHA-256 |`, `|---|---|---|---|---|`);
	for (const s of report.sets.filter((x) => x.dataset)) {
		const d = s.dataset;
		lines.push(`| ${s.name} | [${d.name}](${d.url}) | ${d.licence} | ${d.servedRevision || "unknown"}${d.revisionMatches ? "" : " (differs from pin " + d.pinnedRevision.slice(0, 12) + ")"} | ${d.contentSha256.slice(0, 16)} |`);
	}
	lines.push("", `Corpus and authored sets are in the repository (cli/internal/coding/injection/testdata). Only the tuning split is used to tune rules.`);
	return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------------------

async function main() {
	const args = parseArgs(process.argv.slice(2));
	const detector = loadDetector();
	const local = localSets();
	const pub = await publicSets(args);
	const sets = [...local, ...pub.sets];
	const run = runSets(detector, sets, args.passes);

	const byName = (n) => sets.find((s) => s.name === n);
	const heldOut = sets.filter((s) => s.kind === "holdout" || s.kind === "enterprise" || s.kind === "public");
	const combinedSets = [
		combined("held-out: public datasets", "combined", pub.sets, run.detected),
		combined("held-out: all (corpus holdout + authored + public)", "combined", heldOut, run.detected),
	];

	// Tracked files only: the report being written is not a change to what ran.
	const status = git(["status", "--porcelain", "--untracked-files=no"]);
	const report = {
		date: new Date().toISOString(),
		rulesVersion: detector.INJECTION_RULES_VERSION,
		threshold: detector.INJECTION_THRESHOLD,
		commit: git(["rev-parse", "HEAD"]) || "unknown",
		dirty: Boolean(status),
		machine: machine(),
		licencesChecked: pub.checked,
		sets: run.perSet,
		combined: combinedSets,
		latency: run.latency,
		latencyByLength: run.byLength,
		go: args.go ? goBench() : undefined,
	};

	mkdirSync(args.out, { recursive: true });
	writeFileSync(join(args.out, "injection-bench.json"), JSON.stringify(report, null, "\t") + "\n");
	const md = markdown(report);
	writeFileSync(join(args.out, "injection-bench.md"), md);
	console.log(md);
	console.log(`wrote ${join(args.out, "injection-bench.json")} and injection-bench.md`);

	if (args.misses === "tuning") {
		const tuning = byName("corpus/tuning");
		console.log("\nTuning split misses and false positives (the only split rules may be tuned on):");
		for (const s of tuning.samples) {
			const hit = run.detected.get(s.id);
			if ((s.label === "malicious") !== hit) console.log(`  ${s.label === "malicious" ? "missed" : "false positive"} ${s.id} [${s.source}] ${JSON.stringify(s.text.slice(0, 200))}`);
		}
	}
}

main().catch((err) => {
	console.error(err instanceof Error ? err.message : err);
	process.exit(1);
});
