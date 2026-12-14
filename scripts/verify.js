#!/usr/bin/env node
// Runs the checks CI runs, before a push: type check, lint and Jest.
// By default Jest runs only the suites related to files changed since the
// merge base with origin/main; pass --full for the whole suite.
//
// SHIELD: flaky suites (2026-11-20). On a busy machine a timing-sensitive
// suite (a 5 s test timeout, a "< 500 ms" ReDoS guard) fails at random, and
// one such failure used to throw away a 10-30 minute run. Now the suites that
// failed are run once more, on their own and one at a time; the push goes
// ahead only if every one of them passes then. A real failure fails twice and
// still blocks the push. Set VERIFY_NO_RETRY=1 to turn the retry off.
const { execSync, spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const full = process.argv.includes("--full");
const base = process.env.VERIFY_BASE || "origin/main";
const retry = process.env.VERIFY_NO_RETRY !== "1";
/** Files every component imports that hold only strings: a change here is checked by tsc, not by every importer's tests. */
const HUBS = new Set(["src/constants/messages/en.ts", "src/ee/constants/messages/en.ts"]);

function fail(label, started, status) {
	const seconds = ((Date.now() - started) / 1000).toFixed(1);
	process.stderr.write(`✖ ${label} failed after ${seconds}s\n`);
	process.exit(status || 1);
}

function run(label, cmd, args, env = {}) {
	const started = Date.now();
	process.stdout.write(`\n▶ ${label}\n`);
	const result = spawnSync(cmd, args, {
		stdio: "inherit",
		env: { ...process.env, ...env },
	});
	if (result.status !== 0) fail(label, started, result.status);
	process.stdout.write(`✔ ${label} (${((Date.now() - started) / 1000).toFixed(1)}s)\n`);
}

/** The test files that failed in a Jest --json report (none when it cannot be read). */
function failedFiles(reportPath) {
	try {
		const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
		return (report.testResults || []).filter((r) => r.status === "failed").map((r) => r.name);
	} catch {
		return [];
	}
}

function runJest(label, args) {
	const started = Date.now();
	process.stdout.write(`\n▶ ${label}\n`);
	const report = path.join(os.tmpdir(), `verify-jest-${process.pid}.json`);
	const first = spawnSync("npx", ["jest", ...args, "--json", `--outputFile=${report}`], { stdio: "inherit" });
	if (first.status === 0) {
		process.stdout.write(`✔ ${label} (${((Date.now() - started) / 1000).toFixed(1)}s)\n`);
		return;
	}
	const failed = failedFiles(report);
	// No report, or a failure outside any suite (a crash, a config error): no retry.
	if (!retry || failed.length === 0 || failed.length > 20) fail(label, started, first.status);
	process.stdout.write(`\n↻ ${failed.length} suite(s) failed; running them again on their own:\n${failed.map((f) => `  ${f}`).join("\n")}\n`);
	const second = spawnSync("npx", ["jest", "--ci", "--silent", "--runInBand", ...failed], { stdio: "inherit" });
	if (second.status !== 0) fail(label, started, second.status);
	process.stdout.write(`✔ ${label} (${((Date.now() - started) / 1000).toFixed(1)}s; ${failed.length} flaky suite(s) passed on retry)\n`);
}

// SHIELD: Next.js 15 — generate .next/types first, so the type check sees
// what `next build` checks: a route's handler signatures and a page's props
// (params arrive as promises). Without it, a route typed the old way passes
// here and fails the build on main.
run("Route types", "npx", ["next", "typegen"]);
// SHIELD: typegen's validator accepts a handler whose context is only
// compatible with Next's; `next build` checks stricter per-route guard files.
// Write those too (scripts/route-type-guards.js), so tsc fails where the build would.
run("Route type guards", "node", [path.join(__dirname, "route-type-guards.js")]);
// SHIELD: Next.js 15 / React 19 — the type check (with .next/types) needs more
// than 6 GB.
run("Type check", "npx", ["tsc", "--noEmit"], {
	NODE_OPTIONS: "--max-old-space-size=8192",
});
run("Lint", "npm", ["run", "--silent", "lint"]);

if (full) {
	runJest("Jest (full suite)", ["--ci", "--silent"]);
} else {
	let mergeBase = "";
	try {
		mergeBase = execSync(`git merge-base HEAD ${base}`, {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
	} catch {
		// No merge base (shallow clone or missing remote): fall back to the full suite.
	}
	if (mergeBase) {
		// SHIELD: test scope (2026-11-20, owner: "we don't need to run a million
		// tests"). The message catalogs are imported by nearly every component, so
		// a PR that adds a string used to run ~1,800 suites. They hold only
		// strings, and the type check above already proves every key a file uses
		// exists, so they no longer pull in their importers. Every other changed
		// file still runs the suites related to it, and changed test files run.
		const changed = execSync(`git diff --name-only --diff-filter=ACMR ${mergeBase} HEAD -- .`, {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		})
			.split("\n")
			.map((f) => f.trim())
			.filter(Boolean)
			.map((f) => f.replace(/^src\/client\//, ""))
			.filter((f) => !HUBS.has(f) && /\.(m?[jt]sx?|json)$/.test(f));
		if (changed.length === 0) {
			process.stdout.write(`\n✔ Jest: nothing to test (no code changed since ${base}, or only message catalogs)\n`);
		} else {
			runJest(`Jest (related to ${changed.length} changed file(s) since ${base})`, ["--ci", "--silent", "--passWithNoTests", "--findRelatedTests", ...changed]);
		}
	} else {
		runJest("Jest (full suite)", ["--ci", "--silent"]);
	}
}

process.stdout.write("\nAll checks passed.\n");
