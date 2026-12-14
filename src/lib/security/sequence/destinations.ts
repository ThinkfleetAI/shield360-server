import { PATTERNS } from "./definitions";

// SHIELD: where a call goes. The Go twin is
// cli/internal/coding/sequence/destinations.go; the shared corpus holds the
// two to the same answers. A destination is a host, or a host and at most two
// path segments (an owner and a repository: github.com/acme/app), so an
// organisation can allow its own GitHub organisation without allowing all of
// github.com. A call whose destination cannot be named stays external.

/** A repository's remotes (name → URL) and the remote a bare `git push` goes to. */
export type GitContext = { remotes?: Record<string, string>; default?: string };

const PATH_SEG = /^[a-z0-9._-]{1,39}$/;
const HOST = /^[a-z0-9.-]+$/;

export const normHost = (h: string) => h.trim().toLowerCase().replace(/\.$/, "");

function trimChars(s: string, chars: string): string {
	let a = 0;
	let b = s.length;
	while (a < b && chars.includes(s[a])) a++;
	while (b > a && chars.includes(s[b - 1])) b--;
	return s.slice(a, b);
}

/** A host and a path as a destination; a path that could resolve elsewhere is dropped whole. */
export function destOf(host: string, path: string): string {
	if (!host) return "";
	let p = path.toLowerCase();
	const q = p.search(/[?#]/);
	if (q >= 0) p = p.slice(0, q);
	p = trimChars(p, "/");
	if (p.startsWith("~")) p = p.slice(1);
	p = trimChars(p, "/");
	if (!p) return host;
	const segs = p.split("/");
	if (segs.some((s) => s === "." || s === ".." || s.includes("%"))) return host;
	const kept: string[] = [];
	for (let s of segs) {
		if (kept.length === 2) break;
		if (s.endsWith(".git")) s = s.slice(0, -4);
		if (!s) break;
		if (!PATH_SEG.test(s)) return host;
		kept.push(s);
	}
	return kept.length ? `${host}/${kept.join("/")}` : host;
}

export const hostOf = (dest: string) => {
	const i = dest.indexOf("/");
	return i >= 0 ? dest.slice(0, i) : dest;
};

/** A command's arguments split on ASCII whitespace, quotes removed. */
function argTokens(s: string): string[] {
	return s
		.split(/[\t\n\f\r ]+/)
		.map((t) => trimChars(t, "\"'`"))
		.filter(Boolean);
}

function allMatches(re: RegExp, s: string): RegExpExecArray[] {
	const out: RegExpExecArray[] = [];
	const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
	let m: RegExpExecArray | null;
	while ((m = g.exec(s)) !== null) {
		out.push(m);
		if (m[0] === "") g.lastIndex += 1;
	}
	return out;
}

/** Where `git push` and `gh` commands go. */
export function commandDestinations(command: string, git: GitContext | undefined): string[] {
	const out: string[] = [];
	for (const m of allMatches(PATTERNS.gitPush, command)) {
		const d = gitPushDest(m[1] || "", git);
		if (d) out.push(d);
	}
	for (const m of allMatches(PATTERNS.ghCommand, command)) {
		const d = ghDest((m[1] || "").toLowerCase(), m[2] || "", git);
		if (d) out.push(d);
	}
	return out;
}

const GIT_PUSH_VALUE_FLAGS = new Set(["-o", "--push-option", "--receive-pack", "--exec"]);

const remoteOf = (git: GitContext | undefined, name: string) => {
	const r = git?.remotes;
	return r && Object.prototype.hasOwnProperty.call(r, name) && typeof r[name] === "string" ? r[name] : "";
};

function gitPushDest(args: string, git: GitContext | undefined): string {
	const toks = argTokens(args);
	let remote = "";
	for (let i = 0; i < toks.length && remote === ""; i++) {
		const t = toks[i];
		if (/[<>]/.test(t)) i = toks.length;
		else if (t === "--repo") {
			if (i + 1 < toks.length) remote = toks[i + 1];
			i = toks.length;
		} else if (t.startsWith("--repo=")) remote = t.slice("--repo=".length);
		else if (t.startsWith("-")) {
			if (GIT_PUSH_VALUE_FLAGS.has(t)) i++;
		} else remote = t;
	}
	if (remote === "") {
		if (!git) return "";
		remote = git.default || "origin";
	}
	if (looksLikeGitURL(remote)) return gitURLDest(remote);
	if (!git) return "";
	const u = remoteOf(git, remote);
	return u ? gitURLDest(u) : "";
}

function looksLikeGitURL(s: string): boolean {
	if (s.includes("://") || s.startsWith("/") || s.startsWith(".") || s.startsWith("~") || s.toLowerCase().startsWith("file:")) return true;
	const c = s.indexOf(":");
	return c > 0 && !s.slice(0, c).includes("/");
}

/** A git remote URL as a destination; a local path or file:// is this machine. */
export function gitURLDest(raw: string): string {
	const u = raw.trim().toLowerCase();
	if (!u) return "";
	if (u.startsWith("file:")) return "localhost";
	const i = u.indexOf("://");
	if (i >= 0) {
		const rest = u.slice(i + 3);
		const j = rest.indexOf("/");
		let hostPart = j >= 0 ? rest.slice(0, j) : rest;
		const path = j >= 0 ? rest.slice(j + 1) : "";
		const k = hostPart.lastIndexOf("@");
		if (k >= 0) hostPart = hostPart.slice(k + 1);
		const c = hostPart.indexOf(":");
		if (c >= 0) hostPart = hostPart.slice(0, c);
		const host = normHost(hostPart);
		return HOST.test(host) ? destOf(host, path) : "";
	}
	const c = u.indexOf(":");
	if (c > 0 && !u.slice(0, c).includes("/")) {
		let hostPart = u.slice(0, c);
		const k = hostPart.lastIndexOf("@");
		if (k >= 0) hostPart = hostPart.slice(k + 1);
		const host = normHost(hostPart);
		if (host.length > 1 && HOST.test(host)) return destOf(host, u.slice(c + 1));
	}
	return "localhost";
}

const GH_VALUE_FLAGS = new Set([
	"-X", "--method", "-H", "--header", "-f", "-F", "--field", "--raw-field", "-q", "--jq", "-t", "--template", "--input",
	"--cache", "-p", "--preview", "-b", "--body", "--body-file", "--title", "-B", "--base", "--head", "-l", "--label",
	"-a", "--assignee", "-m", "--milestone", "-d", "--description", "-r", "--reviewer", "--notes", "-n", "--notes-file",
]);

/**
 * gh talks to github.com (or --hostname) about the repository it names, or
 * the one the working directory is in. Gists and new repositories in the
 * developer's own account are named by host only.
 */
function ghDest(sub: string, args: string, git: GitContext | undefined): string {
	const toks = argTokens(args);
	let host = "github.com";
	let repo = "";
	const pos: string[] = [];
	for (let i = 0; i < toks.length; i++) {
		const t = toks[i];
		if (/[<>]/.test(t)) i = toks.length;
		else if (t === "-R" || t === "--repo") {
			if (i + 1 < toks.length) {
				repo = toks[i + 1];
				i++;
			}
		} else if (t.startsWith("--repo=")) repo = t.slice("--repo=".length);
		else if (t === "--hostname") {
			if (i + 1 < toks.length) {
				const h = normHost(toks[i + 1]);
				if (HOST.test(h)) host = h;
				i++;
			}
		} else if (t.startsWith("--hostname=")) {
			const h = normHost(t.slice("--hostname=".length));
			if (HOST.test(h)) host = h;
		} else if (t.startsWith("-")) {
			if (GH_VALUE_FLAGS.has(t)) i++;
		} else pos.push(t);
	}
	const gist = host === "github.com" ? `gist.${host}` : host;
	const repoDest = (spec: string): string => {
		const s = spec.trim().toLowerCase();
		if (s.includes("://")) return gitURLDest(s);
		const parts = s.split("/");
		if (parts.length === 3) {
			const h = normHost(parts[0]);
			if (HOST.test(h)) return destOf(h, `${parts[1]}/${parts[2]}`);
		} else if (parts.length === 2) return destOf(host, s);
		return "";
	};
	const cwdRepo = (): string => {
		// gh picks the base repository from upstream, then github, then origin.
		for (const name of ["upstream", "github", "origin"]) {
			const u = remoteOf(git, name);
			if (u) return gitURLDest(u);
		}
		return "";
	};
	switch (sub) {
		case "gist":
			return gist;
		case "api": {
			let ep = pos.length ? pos[0].toLowerCase().replace(/^\/+/, "") : "";
			if (ep.includes("://")) return "";
			const q = ep.search(/[?#]/);
			if (q >= 0) ep = ep.slice(0, q);
			const seg = ep.split("/");
			if (seg[0] === "repos" && seg.length >= 3) {
				if (seg[1] === "{owner}" || seg[2] === "{repo}") return cwdRepo() || host;
				return destOf(host, `${seg[1]}/${seg[2]}`);
			}
			if ((seg[0] === "orgs" || seg[0] === "users") && seg.length >= 2) return destOf(host, seg[1]);
			if (seg[0].startsWith("gists")) return gist;
			return host;
		}
		case "repo": {
			const action = pos.length ? pos[0].toLowerCase() : "";
			const spec = pos.length > 1 ? pos[1] : "";
			if (action === "create" || action === "fork") {
				if (action === "create" && spec.includes("/")) {
					const d = repoDest(spec);
					if (d) return d;
				}
				return host;
			}
			if (spec) {
				const d = repoDest(spec);
				if (d) return d;
			}
		}
	}
	if (repo) return repoDest(repo) || host;
	return cwdRepo() || host;
}

/**
 * An entry's host matches (subdomains included) and, when the entry names a
 * path, the destination's path starts with it, segment by segment.
 */
export function allowedDest(dest: string, allowed: string[]): boolean {
	const host = hostOf(dest);
	const path = host.length < dest.length ? dest.slice(host.length + 1) : "";
	for (const raw of allowed) {
		let a = raw.trim().toLowerCase();
		if (a.startsWith("*")) a = a.slice(1);
		if (a.startsWith(".")) a = a.slice(1);
		if (!a || a.startsWith("mcp:")) continue;
		if (a.endsWith("/")) a = a.slice(0, -1);
		const ah = hostOf(a);
		const ap = ah.length < a.length ? a.slice(ah.length + 1) : "";
		if (host !== ah && !host.endsWith(`.${ah}`)) continue;
		if (!ap || path === ap || path.startsWith(`${ap}/`)) return true;
	}
	return false;
}
