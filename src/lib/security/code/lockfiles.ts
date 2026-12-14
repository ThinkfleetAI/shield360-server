import type { DependencyPackage } from "./dependency-scan";

// SHIELD: code security — the package lists in a repository's lock and
// manifest files, read without running anything.
//
// Repository scanning (repo-scan.ts) fetches only the files named in
// LOCKFILE_NAMES and hands each one here. Each parser reads what it needs with
// plain string and JSON handling (no YAML, TOML or XML library, so a file
// cannot reach a parser's extension points), keeps exact versions only (a
// range such as ^1.2 cannot be matched), and stops at MAX_PACKAGES_PER_FILE.
// A file that does not parse yields nothing rather than an error.

export const MAX_LOCKFILE_BYTES = 5 * 1024 * 1024;
export const MAX_PACKAGES_PER_FILE = 20_000;

type Parser = (text: string, file: string) => DependencyPackage[];

const NAME = /^[A-Za-z0-9@_][A-Za-z0-9@/._+~:-]{0,213}$/;
const VERSION = /^v?[0-9][0-9A-Za-z.+_~-]{0,99}$/;

class Collector {
	readonly out: DependencyPackage[] = [];
	private readonly seen = new Set<string>();
	constructor(
		private readonly ecosystem: string,
		private readonly file: string
	) {}
	get full() {
		return this.out.length >= MAX_PACKAGES_PER_FILE;
	}
	add(name: string | undefined, version: string | undefined, direct = false) {
		if (this.full || !name || !version) return;
		const n = name.trim();
		const v = version.trim();
		if (!NAME.test(n) || !VERSION.test(v)) return;
		const key = `${n}\u0000${v}`;
		if (this.seen.has(key)) return;
		this.seen.add(key);
		this.out.push({ ecosystem: this.ecosystem, name: n, version: v, direct, file: this.file });
	}
}

function json(text: string): Record<string, unknown> | null {
	try {
		const parsed = JSON.parse(text);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** npm package-lock.json / npm-shrinkwrap.json, lockfile v1 to v3. */
export const parsePackageLock: Parser = (text, file) => {
	const c = new Collector("npm", file);
	const lock = json(text);
	if (!lock) return c.out;
	const packages = obj(lock.packages);
	const root = obj(packages[""]);
	const direct = new Set([...Object.keys(obj(root.dependencies)), ...Object.keys(obj(root.devDependencies)), ...Object.keys(obj(root.optionalDependencies))]);
	if (Object.keys(packages).length) {
		for (const [key, raw] of Object.entries(packages)) {
			if (c.full) break;
			const at = key.lastIndexOf("node_modules/");
			if (at < 0) continue;
			const entry = obj(raw);
			if (entry.link === true) continue;
			const name = str(entry.name) ?? key.slice(at + "node_modules/".length);
			c.add(name, str(entry.version), key === `node_modules/${name}` && direct.has(name));
		}
		return c.out;
	}
	// v1: a nested dependencies tree.
	const walk = (deps: Record<string, unknown>, top: boolean) => {
		for (const [name, raw] of Object.entries(deps)) {
			if (c.full) return;
			const entry = obj(raw);
			c.add(name, str(entry.version), top && direct.size === 0 ? entry.dev !== true : false);
			walk(obj(entry.dependencies), false);
		}
	};
	walk(obj(lock.dependencies), true);
	return c.out;
};

/** pnpm-lock.yaml (v5 `/name/1.2.3`, v6 `/name@1.2.3`, v9 `name@1.2.3`), read line by line under `packages:`. */
export const parsePnpmLock: Parser = (text, file) => {
	const c = new Collector("npm", file);
	let inPackages = false;
	for (const line of text.split(/\r?\n/)) {
		if (c.full) break;
		if (/^\S/.test(line)) {
			inPackages = /^(packages|snapshots):\s*$/.test(line);
			continue;
		}
		if (!inPackages) continue;
		const m = /^ {2}['"]?\/?((?:@[^/\s'"]+\/)?[^@/\s'"(]+)[@/]([0-9][^(\s'":]*)/.exec(line);
		if (m) c.add(m[1], m[2]);
	}
	return c.out;
};

/** yarn.lock, classic (v1) and Berry: each block's first spec names the package, its `version` line the version. */
export const parseYarnLock: Parser = (text, file) => {
	const c = new Collector("npm", file);
	let name: string | null = null;
	let skip = false;
	for (const line of text.split(/\r?\n/)) {
		if (c.full) break;
		if (line && !/^\s/.test(line) && !line.startsWith("#")) {
			const spec = line.replace(/:\s*$/, "").split(",")[0].trim().replace(/^"|"$/g, "");
			const at = spec.indexOf("@", 1);
			name = at > 0 ? spec.slice(0, at) : null;
			skip = /@(workspace|link|portal|file|patch):/.test(spec) || name === "__metadata";
			continue;
		}
		const m = /^ {2}version:?\s+"?([^"\s]+)"?\s*$/.exec(line);
		if (m && name && !skip) c.add(name, m[1]);
	}
	return c.out;
};

/** requirements*.txt: pinned lines only (`name==1.2.3`, `name[extra]===1.2.3 ; marker`). */
export const parseRequirements: Parser = (text, file) => {
	const c = new Collector("pypi", file);
	for (const raw of text.split(/\r?\n/)) {
		if (c.full) break;
		const line = raw.replace(/\s+#.*$/, "").trim();
		if (!line || line.startsWith("#") || line.startsWith("-")) continue;
		const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*===?\s*([0-9][^\s;,]*)\s*(?:;.*)?$/.exec(line);
		if (m) c.add(m[1], m[2], true);
	}
	return c.out;
};

/** `[[package]]` tables with `name = "…"` and `version = "…"` (poetry.lock, Cargo.lock). */
function tomlPackages(text: string, c: Collector, keep: (fields: Record<string, string>) => boolean) {
	let fields: Record<string, string> | null = null;
	const flush = () => {
		if (fields && keep(fields)) c.add(fields.name, fields.version);
	};
	for (const line of text.split(/\r?\n/)) {
		if (c.full) break;
		if (/^\s*\[\[package\]\]\s*$/.test(line)) {
			flush();
			fields = {};
			continue;
		}
		if (/^\s*\[/.test(line)) {
			flush();
			fields = null;
			continue;
		}
		const m = /^\s*(name|version|source|category)\s*=\s*"([^"]*)"/.exec(line);
		if (fields && m) fields[m[1]] = m[2];
	}
	flush();
}

export const parsePoetryLock: Parser = (text, file) => {
	const c = new Collector("pypi", file);
	tomlPackages(text, c, () => true);
	return c.out;
};

/** Cargo.lock: crates from a registry or git; the workspace's own crates have no `source`. */
export const parseCargoLock: Parser = (text, file) => {
	const c = new Collector("cargo", file);
	tomlPackages(text, c, (f) => Boolean(f.source));
	return c.out;
};

/** Pipfile.lock: `default` and `develop`, `"version": "==1.2.3"`. */
export const parsePipfileLock: Parser = (text, file) => {
	const c = new Collector("pypi", file);
	const lock = json(text);
	if (!lock) return c.out;
	for (const section of ["default", "develop"]) {
		for (const [name, raw] of Object.entries(obj(lock[section]))) {
			const version = str(obj(raw).version);
			if (version?.startsWith("==")) c.add(name, version.replace(/^===?/, ""), section === "default");
		}
	}
	return c.out;
};

/** go.mod: the `require` lines (single and block); `// indirect` marks a transitive module. go.sum is not needed. */
export const parseGoMod: Parser = (text, file) => {
	const c = new Collector("go", file);
	let block = false;
	for (const raw of text.split(/\r?\n/)) {
		if (c.full) break;
		const line = raw.trim();
		if (/^require\s*\($/.test(line)) {
			block = true;
			continue;
		}
		if (block && line === ")") {
			block = false;
			continue;
		}
		const body = block ? line : /^require\s+(.*)$/.exec(line)?.[1];
		if (!body) continue;
		const m = /^(\S+)\s+(v\S+)/.exec(body);
		if (m) c.add(m[1], m[2], !/\/\/\s*indirect/.test(body));
	}
	return c.out;
};

/** Gemfile.lock: the gems under a GEM section's `specs:` (four-space entries; six-space ones are their requirements). */
export const parseGemfileLock: Parser = (text, file) => {
	const c = new Collector("rubygems", file);
	let inSpecs = false;
	for (const line of text.split(/\r?\n/)) {
		if (c.full) break;
		if (/^\S/.test(line)) {
			inSpecs = false;
			continue;
		}
		if (/^ {2}specs:\s*$/.test(line)) {
			inSpecs = true;
			continue;
		}
		if (!inSpecs) continue;
		const m = /^ {4}([A-Za-z0-9._-]+) \(([0-9][^)\s]*)\)\s*$/.exec(line);
		if (m) c.add(m[1], m[2].replace(/-(x86|x64|arm|aarch|universal|java|mingw|darwin|linux)[\w-]*$/, ""));
	}
	return c.out;
};

/** NuGet packages.lock.json: every target framework's resolved packages, projects left out. */
export const parseNugetLock: Parser = (text, file) => {
	const c = new Collector("nuget", file);
	const lock = json(text);
	if (!lock) return c.out;
	for (const framework of Object.values(obj(lock.dependencies))) {
		for (const [name, raw] of Object.entries(obj(framework))) {
			const entry = obj(raw);
			if (entry.type === "Project") continue;
			c.add(name, str(entry.resolved), entry.type === "Direct");
		}
	}
	return c.out;
};

/** pom.xml: `<dependency>` elements with a literal version (a `${property}` cannot be resolved without the build). */
export const parsePom: Parser = (text, file) => {
	const c = new Collector("maven", file);
	const tag = (block: string, name: string) => new RegExp(`<${name}>\\s*([^<\\s]+)\\s*</${name}>`).exec(block)?.[1];
	const body = text.replace(/<!--[\s\S]*?-->/g, "");
	for (const m of body.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
		if (c.full) break;
		const block = m[1];
		const group = tag(block, "groupId");
		const artifact = tag(block, "artifactId");
		const version = tag(block, "version");
		if (group && artifact && version && !version.includes("$")) c.add(`${group}:${artifact}`, version, true);
	}
	return c.out;
};

/** gradle.lockfile (and buildscript-gradle.lockfile): `group:artifact:version=configurations`. */
export const parseGradleLock: Parser = (text, file) => {
	const c = new Collector("maven", file);
	for (const line of text.split(/\r?\n/)) {
		if (c.full) break;
		const m = /^([^#:\s]+):([^:\s]+):([^=\s]+)=/.exec(line.trim());
		if (m) c.add(`${m[1]}:${m[2]}`, m[3]);
	}
	return c.out;
};

/** The parser for a file name, or null when it is not one Shield360 reads. */
export function lockfileParser(path: string): Parser | null {
	const base = path.split("/").pop() || "";
	if (base === "package-lock.json" || base === "npm-shrinkwrap.json") return parsePackageLock;
	if (base === "pnpm-lock.yaml") return parsePnpmLock;
	if (base === "yarn.lock") return parseYarnLock;
	if (/^requirements[\w.-]*\.txt$/.test(base)) return parseRequirements;
	if (base === "poetry.lock") return parsePoetryLock;
	if (base === "Pipfile.lock") return parsePipfileLock;
	if (base === "go.mod") return parseGoMod;
	if (base === "Cargo.lock") return parseCargoLock;
	if (base === "Gemfile.lock") return parseGemfileLock;
	if (base === "packages.lock.json") return parseNugetLock;
	if (base === "pom.xml") return parsePom;
	if (base === "gradle.lockfile" || base === "buildscript-gradle.lockfile") return parseGradleLock;
	return null;
}

/** Directories never read: installed copies and vendored trees, not the project's own manifests. */
const SKIPPED_DIRS = /(^|\/)(node_modules|vendor|\.git|bower_components|site-packages|\.venv|venv|target|dist|build)\//;

/** Whether a repository path is a lock or manifest file Shield360 fetches. */
export function isLockfilePath(path: string): boolean {
	return path.length <= 300 && !SKIPPED_DIRS.test(path) && lockfileParser(path) !== null;
}

/** The packages a file lists, or none when it is too large or not a known file. */
export function parseLockfile(path: string, text: string): DependencyPackage[] {
	const parser = lockfileParser(path);
	if (!parser || Buffer.byteLength(text) > MAX_LOCKFILE_BYTES) return [];
	try {
		return parser(text, path);
	} catch {
		return [];
	}
}
