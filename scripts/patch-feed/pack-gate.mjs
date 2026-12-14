// SHIELD: virtual patching — the checks a feed body passes before it is
// signed (sign.mjs) and a draft passes before review (draft.mjs).
//
//   validateBody   the server's own feed validator (lib/security/patch-feed/
//                  validate.ts, loaded with jiti): the same checks ingest
//                  applies, SDK rule shapes included, merged over the
//                  bundled catalog.
//   runPackTests   cli/cmd/shield360-packtest: every Edge pack compiled on
//                  its own the way Edge loads it, each hit must match and no
//                  miss may, inspection p99 inside the budget, and the
//                  passing packs built together with the rule set.
//
// SHIELD360_PACKTEST_BIN names a prebuilt shield360-packtest binary (CI, or
// a machine without Go); otherwise `go run ./cmd/shield360-packtest` runs
// from the repo's cli/ directory.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const clientRoot = path.resolve(here, "..", "..");
const cliRoot = path.resolve(clientRoot, "..", "..", "cli");

let jiti = null;
/** A TypeScript module of the client (path relative to src/client), loaded with jiti. */
export function loadClientModule(rel) {
	if (!jiti) {
		const require = createRequire(import.meta.url);
		// jiti resolves through Node's own resolver, which misses "@/" for JSON
		// imports and picks rasp/advisories.json over rasp/advisories.ts. Resolve
		// "@/" and prefer a .ts module there. A publisher CLI, never the server.
		const Module = require("node:module");
		const resolve = Module._resolveFilename;
		const src = path.join(clientRoot, "src");
		Module._resolveFilename = function (request, ...rest) {
			if (typeof request === "string") {
				if (request.startsWith("@/")) request = path.join(src, request.slice(2));
				if (request.startsWith(src) && !path.extname(request) && existsSync(`${request}.ts`)) request = `${request}.ts`;
			}
			return resolve.call(this, request, ...rest);
		};
		jiti = require("jiti")(fileURLToPath(import.meta.url), { alias: { "@": src }, interopDefault: true });
	}
	return jiti(path.join(clientRoot, rel));
}

/** The server's feed validation over the bundled catalog: { ok: true, body } or { ok: false, field, reason }. */
export function validateBody(body) {
	const validate = loadClientModule("src/lib/security/patch-feed/validate.ts");
	const effective = loadClientModule("src/lib/security/patch-feed/effective.ts");
	return validate.validateFeedBody(body, effective.BUNDLED_CATALOG);
}

/** The Edge packs a body carries (withdrawals left out). */
export function livePacks(edgePacks) {
	return (edgePacks || []).filter((p) => p && p.withdrawn !== true);
}

/**
 * Runs the pack tests on `{ edgePacks }`. Returns { ok, report, output } where
 * report is the tool's JSON report (or null) and output its summary lines.
 */
export function runPackTests(edgePacks, { budget, env = process.env } = {}) {
	const dir = mkdtempSync(path.join(tmpdir(), "shield360-packtest-"));
	try {
		const file = path.join(dir, "packs.json");
		writeFileSync(file, JSON.stringify({ edgePacks }), { mode: 0o600 });
		const args = [];
		if (budget) args.push("--budget", String(budget));
		args.push(file);
		const bin = env.SHIELD360_PACKTEST_BIN;
		const res = bin
			? spawnSync(bin, args, { encoding: "utf8", env })
			: spawnSync("go", ["run", "./cmd/shield360-packtest", ...args], { cwd: cliRoot, encoding: "utf8", env });
		if (res.error) return { ok: false, report: null, output: `could not run the pack tests: ${res.error.message}` };
		let report = null;
		try {
			report = JSON.parse(res.stdout);
		} catch {
			report = null;
		}
		return { ok: res.status === 0 && !!report && report.ok === true, report, output: (res.stderr || "").trim() };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
