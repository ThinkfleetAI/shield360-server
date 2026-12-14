/**
 * @jest-environment node
 */

// SHIELD: the source repository (Shield360-AI/Shield360, formerly
// ThinkfleetAI/Shield360, whose links still redirect to it) is private, so
// customers cannot open anything in it. Nothing they read may link to it or
// tell them to run a command against one of its paths: not the published docs
// (docs/latest, docs/snippets, docs.json), not the in-app setup guides, not
// any link the app shows. Use a public artifact instead (an image on GHCR, a
// download from the customer's own Shield360 server, an npm package, a public
// SDK mirror), an inline snippet, or a docs page; where nothing is public yet,
// say how to get it (for example from support).

import fs from "fs";
import os from "os";
import path from "path";

const REPO = path.join(__dirname, "..", "..", "..", "..", "..");
const CLIENT_SRC = path.join(REPO, "src", "client", "src");

/** Public Shield360 repositories a page may link to (each checked with `gh repo view --json visibility`). */
const PUBLIC_REPOSITORIES = new Set([
	"shield360-go",
	"shield360-python",
	"shield360-js",
	"shield360-dotnet",
	"shield360-action",
]);

// Both organizations: the repositories moved from ThinkfleetAI to Shield360-AI
// and GitHub redirects the old paths, so an old link still reaches them.
const GITHUB_LINK = /(?:github\.com[/:]|raw\.githubusercontent\.com\/)(thinkfleetai|shield360-ai)\/([\w.-]+)/gi;

// Top-level paths of the private repository. A shell line naming one (as an
// argument, a -f file, or a cd target) only works from a checkout.
const REPO_DIRS =
	"(?:deploy|sdk|operator|examples|tools|copilot-agent|cli/scripts|cli/cmd|src/client|src/otel-collector|opentelemetry-gpu-collector|shield360-controller)";
const REPO_PATH = new RegExp(`(?:^|[\\s"'=(\`])(?:\\./)?${REPO_DIRS}/`);
const REPO_CD = new RegExp(`(?:^|[\\s;&])cd\\s+(?:\\./)?${REPO_DIRS}(?:/|\\s|$)`);
const SHELL_LANGUAGES = new Set(["bash", "sh", "shell", "console", "zsh", "powershell", "ps1", "pwsh", "cmd", "dockerfile"]);

// The in-app files whose strings are commands people copy.
const COMMAND_SOURCES = [
	path.join(CLIENT_SRC, "lib", "platform", "connect", "setup-guides.ts"),
	path.join(CLIENT_SRC, "lib", "platform", "collector", "proxy-setup.ts"),
];

/**
 * Lines that open PRs fix, exempt only until they merge: each is matched by
 * file and the start of the line, so nothing else in those files is exempt.
 * Delete an entry once its PR is on main; the list should end up empty.
 */
const PENDING: { file: string; startsWith: string; pr: string }[] = [];

type Finding = { file: string; line: number; text: string; why: string };

function walk(dir: string, keep: (name: string) => boolean): string[] {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) return entry.name === "__tests__" || entry.name === "node_modules" ? [] : walk(full, keep);
		return keep(entry.name) ? [full] : [];
	});
}

const rel = (file: string) => path.relative(REPO, file).split(path.sep).join("/");

/** A private link on this line, if any. A cosign signing identity names the workflow that signed an image; it is not a link. */
function privateLink(line: string): string | null {
	if (line.includes("--certificate-identity")) return null;
	for (const match of line.matchAll(GITHUB_LINK)) {
		const repo = match[2].toLowerCase().replace(/\.git$/, "");
		if (!PUBLIC_REPOSITORIES.has(repo)) return `links ${match[1]}/${match[2]}, which is not public`;
	}
	return null;
}

function repoCommand(line: string): boolean {
	return REPO_PATH.test(line) || REPO_CD.test(line);
}

function pending(file: string, text: string): boolean {
	return PENDING.some((p) => p.file === file && text.startsWith(p.startsWith));
}

function scanDocs(file: string): Finding[] {
	const out: Finding[] = [];
	let fence: string | null = null;
	fs.readFileSync(file, "utf8")
		.split("\n")
		.forEach((raw, i) => {
			const text = raw.trim();
			const marker = text.match(/^(`{3,}|~{3,})\s*([\w+-]*)/);
			if (marker) {
				fence = fence === null ? marker[2].toLowerCase() : null;
				return;
			}
			const link = privateLink(raw);
			if (link) out.push({ file: rel(file), line: i + 1, text, why: link });
			else if (fence !== null && SHELL_LANGUAGES.has(fence) && !text.startsWith("#") && repoCommand(raw)) {
				out.push({ file: rel(file), line: i + 1, text, why: "runs a command against a path in the private repository" });
			}
		});
	return out.filter((f) => !pending(f.file, f.text));
}

function scanCommandSource(file: string): Finding[] {
	return fs
		.readFileSync(file, "utf8")
		.split("\n")
		.flatMap((raw, i) => {
			const text = raw.trim();
			if (text.startsWith("//") || text.startsWith("*") || text.startsWith("/*")) return [];
			return repoCommand(raw) ? [{ file: rel(file), line: i + 1, text, why: "a copied command runs against a path in the private repository" }] : [];
		});
}

function scanAppLinks(file: string): Finding[] {
	return fs
		.readFileSync(file, "utf8")
		.split("\n")
		.flatMap((raw, i) => {
			const link = privateLink(raw);
			return link ? [{ file: rel(file), line: i + 1, text: raw.trim(), why: link }] : [];
		});
}

const DOCS_FILES = [
	...walk(path.join(REPO, "docs", "latest"), (n) => /\.mdx?$/.test(n)),
	...walk(path.join(REPO, "docs", "snippets"), (n) => /\.mdx?$/.test(n)),
	path.join(REPO, "docs", "docs.json"),
];

const report = (findings: Finding[]) => findings.map((f) => `${f.file}:${f.line}: ${f.why}\n    ${f.text}`);

describe("customers are never sent to the private source repository", () => {
	it("the published docs neither link it nor run commands against its paths", () => {
		expect(DOCS_FILES.length).toBeGreaterThan(100);
		expect(report(DOCS_FILES.flatMap(scanDocs))).toEqual([]);
	});

	it("the in-app setup commands do not need a checkout", () => {
		expect(report(COMMAND_SOURCES.flatMap(scanCommandSource))).toEqual([]);
	});

	it("the app shows no link to it", () => {
		const files = walk(CLIENT_SRC, (n) => /\.(tsx?|jsx?)$/.test(n));
		expect(files.length).toBeGreaterThan(100);
		expect(report(files.flatMap(scanAppLinks))).toEqual([]);
	});

	it("catches what it is meant to catch", () => {
		const scan = (text: string) => {
			const dir = fs.mkdtempSync(path.join(os.tmpdir(), "docs-check-"));
			const file = path.join(dir, "page.mdx");
			fs.writeFileSync(file, text);
			try {
				return scanDocs(file).map((f) => f.why);
			} finally {
				fs.rmSync(dir, { recursive: true, force: true });
			}
		};
		// Under either organization (old links redirect), however it is cased.
		for (const org of ["Shield360-AI", "ThinkfleetAI", "shield360-ai", "thinkfleetai"]) {
			expect(scan(`See [the source](https://github.com/${org}/Shield360/tree/main/sdk).`)).toHaveLength(1);
			expect(scan(`\`\`\`bash\ngit clone git@github.com:${org}/Shield360.git\n\`\`\``)).toHaveLength(1);
			expect(scan(`curl https://raw.githubusercontent.com/${org}/Shield360/main/x.json`)).toHaveLength(1);
			expect(scan(`A [private repo](https://github.com/${org}/shield360-marketing).`)).toHaveLength(1);
			expect(scan(`go get github.com/${org}/shield360-go@v1.2.3`)).toEqual([]);
		}
		expect(scan("```bash\nkubectl apply -f deploy/tetragon/policies/\n```")).toHaveLength(1);
		expect(scan("```bash\ndocker build -f ./deploy/edge/Dockerfile .\n```")).toHaveLength(1);
		expect(scan("```shell\ncd copilot-agent\n```")).toHaveLength(1);
		// Allowed: public mirrors, cosign identities, prose and non-shell blocks.
		expect(scan("Uses [shield360-action](https://github.com/Shield360-AI/shield360-action).")).toEqual([]);
		expect(scan("```bash\ncosign verify x --certificate-identity 'https://github.com/Shield360-AI/Shield360/.github/workflows/release-edge.yml@refs/heads/main'\n```")).toEqual([]);
		expect(scan("```yaml\npath: deploy/app.yaml\n```")).toEqual([]);
		expect(scan("```bash\nkubectl apply -f https://app.shield360.ai/api/downloads/tetragon-policies\n```")).toEqual([]);
	});

	it("names only public repositories in its allow-list, and only open PRs as pending", () => {
		for (const repo of PUBLIC_REPOSITORIES) expect(repo).toMatch(/^shield360-[a-z]+$/);
		for (const entry of PENDING) {
			expect(fs.existsSync(path.join(REPO, entry.file))).toBe(true);
			expect(entry.pr).toMatch(/^#\d+$/);
		}
	});
});
