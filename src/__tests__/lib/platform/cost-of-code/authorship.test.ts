jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn() }));

import {
	authorshipFromFiles,
	bucketFor,
	matchLedgerFile,
	repoKeyFor,
	resolveRelease,
	type LedgerFile,
} from "@/lib/platform/cost-of-code/authorship";
import type { CodePath, VersionComparison, VersionRow } from "@/lib/platform/cost-of-code/types";
import { compareVersions, VERSION_THRESHOLDS } from "@/lib/platform/cost-of-code/versions";

function path(overrides: Partial<CodePath>): CodePath {
	return {
		service: "api", entry: "", entryKind: "self", operation: "chat", codeFunction: "", codeFile: "", model: "m", provider: "openai",
		calls: 10, traces: 5, errors: 0, toolCalls: 0, cost: 1, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cachedCalls: 0,
		inputP05: 0, inputP50: 0, outputP90: 0, callsFirst: 0, callsSecond: 0, inputAvgFirst: 0, inputAvgSecond: 0, outputAvgFirst: 0, outputAvgSecond: 0,
		costWithVersion: 0, versions: 0, repository: "", revision: "", codeLine: 0, example: null, ...overrides,
	};
}

function version(overrides: Partial<VersionRow>): VersionRow {
	return {
		service: "api", version: "1", revision: "", repository: "", refName: "", calls: 100, requests: 50, cost: 5, inputTokens: 1000, outputTokens: 100, errors: 0,
		firstSeen: "2026-10-01T00:00:00.000Z", lastSeen: "2026-10-02T00:00:00.000Z", example: null, ...overrides,
	};
}

const REPO = "github.com/acme/api";
const file = (p: string, added = 100, agent = 80, repoKey = REPO): LedgerFile => ({ repoKey, path: p, addedLines: added, agentLines: agent });

describe("matchLedgerFile", () => {
	it("matches exactly, a container path, and a monorepo subdirectory, and refuses ambiguity", () => {
		expect(matchLedgerFile("src/billing.py", [file("src/billing.py")])?.path).toBe("src/billing.py");
		expect(matchLedgerFile("/app/src/billing.py", [file("src/billing.py")])?.path).toBe("src/billing.py");
		expect(matchLedgerFile("src/billing.py", [file("services/api/src/billing.py")])?.path).toBe("services/api/src/billing.py");
		expect(matchLedgerFile("billing.py", [file("a/billing.py"), file("b/billing.py")])).toBeNull();
		expect(matchLedgerFile("src/other.py", [file("src/billing.py")])).toBeNull();
	});
});

describe("bucketFor", () => {
	it("needs enough lines and uses the thresholds", () => {
		expect(bucketFor(0.9, 5)).toBe("unknown");
		expect(bucketFor(0.9, 100)).toBe("agent");
		expect(bucketFor(0.5, 100)).toBe("mixed");
		expect(bucketFor(0.1, 100)).toBe("human");
		expect(bucketFor(null, 0)).toBe("unknown");
	});
});

describe("authorshipFromFiles", () => {
	it("splits cost by the calling file's authorship and counts unmatched files", () => {
		const report = authorshipFromFiles(
			[
				path({ codeFile: "src/agent.py", cost: 6, calls: 60, repository: "https://github.com/acme/api" }),
				path({ codeFile: "src/human.py", cost: 3, calls: 30 }),
				path({ codeFile: "src/missing.py", cost: 1, calls: 10 }),
				path({ codeFile: "", cost: 50 }),
			],
			[REPO],
			[file("src/agent.py", 100, 90), file("src/human.py", 100, 5)]
		);
		expect(report.status).toBe("available");
		expect(report.matchedFiles).toBe(2);
		expect(report.unmatchedFiles).toBe(1);
		expect(Object.fromEntries(report.buckets.map((b) => [b.bucket, b.cost]))).toEqual({ agent: 6, human: 3, unknown: 1 });
		expect(report.files[0]).toMatchObject({ repoPath: "src/agent.py", agentShare: 0.9, bucket: "agent" });
	});

	it("does not match a path whose build names a repository outside the project", () => {
		const report = authorshipFromFiles([path({ codeFile: "src/agent.py", repository: "https://github.com/other/repo" })], [REPO], [file("src/agent.py")]);
		expect(report.status).toBe("no_matches");
	});

	it("says when no path names its file", () => {
		expect(authorshipFromFiles([path({})], [REPO], []).status).toBe("no_file_paths");
	});
});

describe("compareVersions", () => {
	it("compares the newest build with the one before it, per request", () => {
		const [c] = compareVersions([
			version({ version: "1", firstSeen: "2026-10-01T00:00:00.000Z", cost: 5, requests: 50, calls: 50 }),
			version({ version: "2", firstSeen: "2026-10-05T00:00:00.000Z", lastSeen: "2026-10-06T00:00:00.000Z", cost: 15, requests: 100, calls: 300 }),
		]);
		expect(c.latest.version).toBe("2");
		expect(c.latest.costPerRequest).toBeCloseTo(0.15);
		expect(c.delta?.costPerRequestPct).toBeCloseTo(0.5);
		expect(c.delta?.callsPerRequest).toBeCloseTo(2);
		// 0.05 more per request at 100 requests a day, over 30 days.
		expect(c.delta?.monthlyCost).toBeCloseTo(0.05 * 100 * 30);
		expect(c.enoughTraffic).toBe(true);
	});

	it("flags thin traffic and handles a single build", () => {
		const thin = compareVersions([version({ version: "1", requests: 5 }), version({ version: "2", firstSeen: "2026-10-03T00:00:00.000Z" })]);
		expect(thin[0].enoughTraffic).toBe(false);
		expect(VERSION_THRESHOLDS.minRequests).toBeGreaterThan(5);
		const single = compareVersions([version({ service: "solo" })]);
		expect(single[0]).toMatchObject({ previous: null, delta: null, enoughTraffic: false });
	});
});

describe("resolveRelease", () => {
	const SHA_NEW = "b".repeat(40);
	const SHA_OLD = "a".repeat(40);
	const base = (latest: Partial<VersionRow>, previous: Partial<VersionRow>): VersionComparison => ({
		service: "api",
		latest: { ...version(latest), costPerRequest: 0, tokensPerRequest: 0, callsPerRequest: 0 },
		previous: { ...version(previous), costPerRequest: 0, tokensPerRequest: 0, callsPerRequest: 0 },
		enoughTraffic: true,
		delta: null,
		release: null,
	});
	const known = [
		{ repoKey: REPO, sha: SHA_NEW, committedMs: 2, addedLines: 1, agentLines: 1 },
		{ repoKey: REPO, sha: SHA_OLD, committedMs: 1, addedLines: 1, agentLines: 0 },
	];

	it("resolves short revisions within the named repository", () => {
		const out = resolveRelease(base({ revision: SHA_NEW.slice(0, 7), repository: "git@github.com:acme/api.git" }, { revision: SHA_OLD.slice(0, 12) }), [REPO], known);
		expect(out).toMatchObject({ status: "attributed", repoKey: REPO });
	});

	it("looks across project repositories when the build names none", () => {
		expect(resolveRelease(base({ revision: SHA_NEW }, { revision: SHA_OLD }), [REPO, "github.com/acme/web"], known).status).toBe("attributed");
	});

	it("says why it could not attribute", () => {
		expect(resolveRelease(base({ revision: "" }, { revision: SHA_OLD }), [REPO], known).status).toBe("no_revision");
		expect(resolveRelease(base({ revision: SHA_NEW, repository: "https://github.com/other/x" }, { revision: SHA_OLD }), [REPO], known).status).toBe("repository_not_in_project");
		expect(resolveRelease(base({ revision: "c".repeat(40) }, { revision: SHA_OLD }), [REPO], known).status).toBe("commits_not_walked");
	});
});

describe("repoKeyFor", () => {
	it("maps repository URLs to the ledger's repo key", () => {
		expect(repoKeyFor("https://github.com/Acme/API")).toBe("github.com/acme/api");
		expect(repoKeyFor("https://gitlab.com/acme/api")).toBe("");
	});
});
