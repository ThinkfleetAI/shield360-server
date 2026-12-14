// SHIELD: security consolidation — Security → Vulnerabilities, one screen for
// what is vulnerable in what the apps run (pure, client-safe):
//
//   ?tab=dependencies (absent)  known CVEs in the apps' packages, with their virtual patches
//   ?tab=os                     known CVEs in hosts' and workloads' OS packages, with containment
//   ?tab=code                   what `shield360 scan` found (?scan= one scan), and with
//                               ?view=runtime what RASP found in normal traffic (passive IAST;
//                               ?fingerprint= one finding)
//
// The pages it replaced redirect here with their query: /security/known-cves
// (Dependencies; OS packages are the tab beside it), /security/code (Code) and
// /compliance/vulnerabilities (Code, found at runtime).

export const VULNERABILITIES_PATH = "/security/vulnerabilities";

export const VULN_TABS = ["dependencies", "os", "code"] as const;
export type VulnTab = (typeof VULN_TABS)[number];
export const vulnTabOf = (raw: string | null | undefined): VulnTab => ((VULN_TABS as readonly string[]).includes(raw ?? "") ? (raw as VulnTab) : "dependencies");

export const CODE_VIEWS = ["scans", "runtime"] as const;
export type CodeView = (typeof CODE_VIEWS)[number];
export const codeViewOf = (raw: string | null | undefined): CodeView => (raw === "runtime" ? "runtime" : "scans");

/** One tab (and, for Code, one view) of the screen, with more of the query. */
export function vulnerabilitiesHref(tab: VulnTab, extra: Record<string, string> = {}, view: CodeView = "scans"): string {
	const q = new URLSearchParams();
	if (tab !== "dependencies") q.set("tab", tab);
	if (tab === "code" && view === "runtime") q.set("view", "runtime");
	for (const [k, v] of Object.entries(extra)) if (v) q.set(k, v);
	const rest = q.toString();
	return rest ? `${VULNERABILITIES_PATH}?${rest}` : VULNERABILITIES_PATH;
}

type Search = Record<string, string | string[] | undefined>;
const LEGACY = { "known-cves": { tab: "dependencies", view: null }, code: { tab: "code", view: null }, iast: { tab: "code", view: "runtime" } } as const;

/** Where an old page's address leads: its tab, with its own query kept (a stray tab or view is the new screen's). */
export function legacyVulnerabilitiesRedirect(page: keyof typeof LEGACY, search: Search): string {
	const { tab, view } = LEGACY[page];
	const q = new URLSearchParams();
	if (tab !== "dependencies") q.set("tab", tab);
	if (view) q.set("view", view);
	for (const [k, v] of Object.entries(search || {})) {
		if (k === "tab" || k === "view") continue;
		for (const one of Array.isArray(v) ? v : v === undefined ? [] : [v]) q.append(k, one);
	}
	const rest = q.toString();
	return rest ? `${VULNERABILITIES_PATH}?${rest}` : VULNERABILITIES_PATH;
}
