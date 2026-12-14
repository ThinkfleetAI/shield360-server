import { scannerRepoKey } from "@/lib/platform/connectors/scanner/target";

// SHIELD: cost by repository — one key per git repository, however a remote
// was spelled.
//
// GitHub remotes get the key the scanner and AI code already join on
// (`github.com/owner/repo`, connectors/scanner/target.ts scannerRepoKey), so
// a repository here is the same row as on /ai-code. Any other host gets the
// same treatment by hand: scheme, user info, port, query, `.git` and trailing
// slashes gone, the SSH colon made a slash, lower case. "" when there is no
// repository.

export function repositoryKey(value: unknown): string {
	const raw = String(value ?? "").trim();
	if (!raw) return "";
	const github = scannerRepoKey(raw);
	if (github) return github;
	let v = raw
		.toLowerCase()
		.replace(/[?#].*$/, "")
		.replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
		.replace(/^[^@/]+@/, "");
	// host:port/path (ssh://host:22/...) and host:path (scp-like).
	v = v.replace(/^([^/:]+):\d+\//, "$1/").replace(/^([^/:]+):/, "$1/");
	v = v.replace(/\/{2,}/g, "/").replace(/\/+$/, "").replace(/\.git$/, "").replace(/\/+$/, "");
	return v.includes("/") ? v : "";
}

/** The `owner/repo` a key ends in, for display. */
export function repositoryLabel(key: string): string {
	const parts = key.split("/").filter(Boolean);
	return parts.length >= 2 ? parts.slice(-2).join("/") : key;
}
