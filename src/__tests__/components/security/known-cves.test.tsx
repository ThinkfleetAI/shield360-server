/**
 * @jest-environment jsdom
 *
 * SHIELD: virtual patching — Known CVEs: the table (CVE, severity, app and
 * version → fixed, Edge and SDK status), Protect in monitor and block with a
 * confirmation, the drill-down to the advisory, and the loading, empty,
 * error, forbidden, read-only, frozen and unavailable states. With the public
 * advisory import: KEV / EPSS / CVSS signals, coverage per CVE and the
 * environment's coverage summary, the KEV, coverage and severity filters,
 * the source and exploitation drill-down, and the import states.
 */
jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: (h?: Record<string, string>) => ({ ...(h || {}) }) }));

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import KnownCves, { scopeExposures, type KnownCvesData } from "@/components/(playground)/security/known-cves/known-cves";
import getMessage from "@/constants/messages";
import type { Exposure } from "@/lib/security/patch-feed/exposure";
import { getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";

const m = getMessage();

const exposure = (over: Partial<Exposure> = {}): Exposure => ({
	advisory: "CVE-2025-29927",
	aliases: ["GHSA-f82v-jwr5-mffw"],
	title: "Next.js middleware authorization bypass",
	severity: "critical",
	ecosystem: "npm",
	packages: ["next"],
	ranges: [["14.0.0", "14.2.25"]],
	references: ["https://github.com/vercel/next.js/security/advisories/GHSA-f82v-jwr5-mffw"],
	protections: { edge: [{ id: "next-middleware-subrequest", ruleIds: [88000001], messages: ["bypass header"] }], sdk: [{ id: "vp.next-middleware-bypass", title: "Next bypass", severity: "critical", matches: ["header:x-middleware-subrequest present"] }] },
	assets: [
		{
			kind: "app",
			name: "shop",
			ecosystem: "npm",
			package: "next",
			version: "14.2.0",
			fixed: "14.2.25",
			reportedFixed: null,
			firstSeen: "2026-11-01T00:00:00.000Z",
			lastSeen: "2026-11-20T00:00:00.000Z",
			status: "affected",
			edge: { available: true, mode: "off", viaFlow: false },
			sdk: { available: true, mode: "monitor", viaFlow: true },
		},
	],
	resolved: false,
	firstSeen: "2026-11-01T00:00:00.000Z",
	lastSeen: "2026-11-20T00:00:00.000Z",
	origins: ["bundled"],
	osv: [],
	cvss: null,
	kev: null,
	epss: null,
	coverage: "patched",
	...over,
});

const data = (over: Partial<KnownCvesData> = {}): KnownCvesData => ({
	exposures: [exposure()],
	unavailable: [],
	feed: null,
	window: { days: 30 },
	coverage: { patched: 1, guarded: 0, generic: 0, upgrade: 0, total: 1 },
	import: { enabled: true, last: { startedAt: "2026-11-20T04:23:00.000Z", finishedAt: "2026-11-20T04:25:00.000Z", status: "ok", held: 120 } },
	canManage: true,
	canManageEdge: true,
	freeze: { inForce: false, stopsYou: false, reason: "", endsAt: null },
	commentMode: "off",
	requireApproval: false,
	...over,
});

type Reply = { status: number; body: unknown };
let replies: Record<string, () => Reply>;

beforeEach(() => {
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => (selector === getPingStatus ? "success" : undefined));
	replies = { list: () => ({ status: 200, body: { data: data() } }) };
	global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
		const key = String(url).includes("/protect") ? "protect" : String(url).includes("advisory=") ? "detail" : "list";
		const r = (replies[key] ?? (() => ({ status: 500, body: {} })))();
		void init;
		return { ok: r.status < 400, status: r.status, json: async () => r.body } as Response;
	}) as unknown as typeof fetch;
});

it("shows each affected app with its version, the fixed version and each layer's status", async () => {
	render(<KnownCves />);
	await waitFor(() => expect(screen.getByText("CVE-2025-29927")).toBeInTheDocument());
	expect(within(screen.getByRole("table")).getByText(m.KCVE_SEVERITY_LABEL.critical)).toBeInTheDocument();
	expect(screen.getByText(m.KCVE_VERSION_TO_FIXED("next", "14.2.0", "14.2.25"))).toBeInTheDocument();
	// The Edge badge (and the SDK "Off" action shares the word).
	expect(screen.getAllByText(m.KCVE_MODE_LABEL.off)).toHaveLength(2);
	expect(screen.getByText(m.KCVE_MODE_LABEL.monitor)).toBeInTheDocument();
	expect(screen.getByText(m.KCVE_VIA_FLOW)).toBeInTheDocument();
	expect(screen.getByText(m.KCVE_ASSET_STATUS.affected)).toBeInTheDocument();
});

it("protects in monitor after a confirmation, and sends confirmBlock only for block", async () => {
	replies.protect = () => ({ status: 200, body: { data: { changed: true, mode: "monitor" } } });
	render(<KnownCves />);
	await waitFor(() => expect(screen.getByText("CVE-2025-29927")).toBeInTheDocument());
	fireEvent.click(screen.getByRole("button", { name: m.KCVE_ACTION_ARIA(m.KCVE_ACTION_MONITOR, m.KCVE_LAYER_LABEL.edge, "CVE-2025-29927", "shop") }));
	expect(screen.getByRole("dialog")).toHaveTextContent(m.KCVE_MONITOR_HINT.edge);
	fireEvent.click(screen.getByRole("button", { name: m.KCVE_CONFIRM }));
	await waitFor(() => expect((global.fetch as jest.Mock).mock.calls.some(([u]) => String(u).endsWith("/protect"))).toBe(true));
	const sent = JSON.parse((global.fetch as jest.Mock).mock.calls.find(([u]) => String(u).endsWith("/protect"))[1].body);
	expect(sent).toEqual({ advisory: "CVE-2025-29927", asset: "shop", layer: "edge", mode: "monitor" });

	await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
	fireEvent.click(screen.getByRole("button", { name: m.KCVE_ACTION_ARIA(m.KCVE_ACTION_BLOCK, m.KCVE_LAYER_LABEL.sdk, "CVE-2025-29927", "shop") }));
	expect(screen.getByRole("dialog")).toHaveTextContent(m.KCVE_BLOCK_WARNING.sdk);
	fireEvent.click(screen.getByRole("button", { name: m.KCVE_CONFIRM_BLOCK }));
	await waitFor(() => expect((global.fetch as jest.Mock).mock.calls.filter(([u]) => String(u).endsWith("/protect"))).toHaveLength(2));
	const block = JSON.parse((global.fetch as jest.Mock).mock.calls.filter(([u]) => String(u).endsWith("/protect"))[1][1].body);
	expect(block).toMatchObject({ layer: "sdk", mode: "block", confirmBlock: true });
});

// SHIELD: virtual patching — "our virtual patch doesn't appear to be set": after Protect the screen reads the list again and shows the patch on.
it("shows the Edge patch as on after Protect, from the list read again", async () => {
	let protectedNow = false;
	replies.protect = () => {
		protectedNow = true;
		return { status: 200, body: { data: { changed: true, mode: "monitor" } } };
	};
	replies.list = () => ({ status: 200, body: { data: data(protectedNow ? { exposures: [exposure({ assets: [{ ...exposure().assets[0], edge: { available: true, mode: "monitor", viaFlow: true } }] })] } : {}) } });
	render(<KnownCves />);
	await waitFor(() => expect(screen.getByText("CVE-2025-29927")).toBeInTheDocument());
	fireEvent.click(screen.getByRole("button", { name: m.KCVE_ACTION_ARIA(m.KCVE_ACTION_MONITOR, m.KCVE_LAYER_LABEL.edge, "CVE-2025-29927", "shop") }));
	fireEvent.click(screen.getByRole("button", { name: m.KCVE_CONFIRM }));
	await waitFor(() => expect(screen.getByRole("button", { name: m.KCVE_ACTION_ARIA(m.KCVE_ACTION_OFF, m.KCVE_LAYER_LABEL.edge, "CVE-2025-29927", "shop") })).toBeInTheDocument());
	expect(screen.queryByRole("button", { name: m.KCVE_ACTION_ARIA(m.KCVE_ACTION_MONITOR, m.KCVE_LAYER_LABEL.edge, "CVE-2025-29927", "shop") })).not.toBeInTheDocument();
	expect(screen.getAllByText(m.KCVE_VIA_FLOW)).toHaveLength(2);
	expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

// SHIELD: security consolidation — the Vulnerabilities screen's Dependencies and OS packages tabs.
describe("scopes", () => {
	const host = () => exposure({ advisory: "CVE-2024-6387", title: "OpenSSH regreSSHion", coverage: "upgrade", assets: [{ ...exposure().assets[0], kind: "host", name: "web-1", package: "openssh-server" }] });
	const both = () => data({ exposures: [exposure(), host()], coverage: { patched: 1, guarded: 0, generic: 0, upgrade: 1, total: 2 } });

	it("keeps an app's packages on Dependencies and hosts' and workloads' OS packages on OS packages, with their own coverage", () => {
		expect(scopeExposures(both(), "dependencies").exposures.map((e) => e.advisory)).toEqual(["CVE-2025-29927"]);
		expect(scopeExposures(both(), "dependencies").coverage).toEqual({ patched: 1, guarded: 0, generic: 0, upgrade: 0, total: 1 });
		expect(scopeExposures(both(), "os").exposures.map((e) => e.advisory)).toEqual(["CVE-2024-6387"]);
		expect(scopeExposures(both(), "os").coverage).toEqual({ patched: 0, guarded: 0, generic: 0, upgrade: 1, total: 1 });
		expect(scopeExposures(both()).exposures).toHaveLength(2);
	});

	it("shows only the tab's CVEs", async () => {
		replies.list = () => ({ status: 200, body: { data: both() } });
		render(<KnownCves scope="os" />);
		await waitFor(() => expect(screen.getByText("CVE-2024-6387")).toBeInTheDocument());
		expect(screen.queryByText("CVE-2025-29927")).not.toBeInTheDocument();
	});
});

it("shows the server's refusal", async () => {
	replies.protect = () => ({ status: 409, body: { err: m.KCVE_REFUSALS.not_flow_enabled, code: "not_flow_enabled" } });
	render(<KnownCves />);
	await waitFor(() => expect(screen.getByText("CVE-2025-29927")).toBeInTheDocument());
	fireEvent.click(screen.getByRole("button", { name: m.KCVE_ACTION_ARIA(m.KCVE_ACTION_OFF, m.KCVE_LAYER_LABEL.sdk, "CVE-2025-29927", "shop") }));
	fireEvent.click(screen.getByRole("button", { name: m.KCVE_CONFIRM }));
	expect(await screen.findByRole("alert")).toHaveTextContent(m.KCVE_REFUSALS.not_flow_enabled);
});

it("opens the advisory on a row click: ranges, rules, what they match and their matches", async () => {
	replies.detail = () => ({
		status: 200,
		body: { data: { exposure: exposure(), hits: { edge: { "88000001": 4 }, edgeHours: 24, rasp: [{ layer: "sdk", rule: "vp.next-middleware-bypass", app: "shop", decision: "monitored", events: 3, lastSeen: "2026-11-20 10:00:00.000" }], raspDays: 7 }, unavailable: [] } },
	});
	render(<KnownCves />);
	await waitFor(() => expect(screen.getByText("CVE-2025-29927")).toBeInTheDocument());
	fireEvent.click(screen.getByText("CVE-2025-29927"));
	const detail = await screen.findByTestId("known-cve-detail");
	expect(detail).toHaveTextContent(m.KCVE_RANGE("14.0.0", "14.2.25"));
	expect(detail).toHaveTextContent("88000001");
	expect(detail).toHaveTextContent(m.KCVE_EDGE_HITS(4, 24));
	expect(detail).toHaveTextContent("header:x-middleware-subrequest present");
	expect(detail).toHaveTextContent("GHSA-f82v-jwr5-mffw");
	expect(String((global.fetch as jest.Mock).mock.calls.find(([u]) => String(u).includes("advisory="))[0])).toContain("advisory=CVE-2025-29927");
});

it("is read-only without permission and offers no action", async () => {
	replies.list = () => ({ status: 200, body: { data: data({ canManage: false, canManageEdge: false }) } });
	render(<KnownCves />);
	await waitFor(() => expect(screen.getByText(m.KCVE_READ_ONLY)).toBeInTheDocument());
	expect(within(screen.getByRole("table")).queryByRole("button", { name: /Protect|Block/ })).not.toBeInTheDocument();
});

it("says a freeze stops changes and offers no action", async () => {
	replies.list = () => ({ status: 200, body: { data: data({ freeze: { inForce: true, stopsYou: true, reason: "Release week", endsAt: null } }) } });
	render(<KnownCves />);
	await waitFor(() => expect(screen.getByText(m.KCVE_FROZEN_WITH_REASON("Release week"))).toBeInTheDocument());
	expect(screen.queryByRole("button", { name: m.KCVE_ACTION_ARIA(m.KCVE_ACTION_MONITOR, m.KCVE_LAYER_LABEL.edge, "CVE-2025-29927", "shop") })).not.toBeInTheDocument();
});

it("shows the empty, unavailable, forbidden and error states", async () => {
	replies.list = () => ({ status: 200, body: { data: data({ exposures: [] }) } });
	const { unmount } = render(<KnownCves />);
	await waitFor(() => expect(screen.getByText(m.KCVE_EMPTY)).toBeInTheDocument());
	unmount();

	replies.list = () => ({ status: 200, body: { data: data({ exposures: [], unavailable: ["components"] }) } });
	const second = render(<KnownCves />);
	await waitFor(() => expect(screen.getByText(m.KCVE_EMPTY_UNAVAILABLE)).toBeInTheDocument());
	expect(screen.getByText(m.KCVE_UNAVAILABLE(m.KCVE_PART_LABEL.components))).toBeInTheDocument();
	second.unmount();

	replies.list = () => ({ status: 403, body: {} });
	const third = render(<KnownCves />);
	await waitFor(() => expect(screen.getByText(m.KCVE_FORBIDDEN)).toBeInTheDocument());
	third.unmount();

	replies.list = () => ({ status: 500, body: {} });
	render(<KnownCves />);
	await waitFor(() => expect(screen.getByText(m.KCVE_LOAD_FAILED)).toBeInTheDocument());
	expect(screen.getByRole("button", { name: m.KCVE_RETRY })).toBeInTheDocument();
});

it("hides resolved CVEs until asked", async () => {
	replies.list = () => ({ status: 200, body: { data: data({ exposures: [exposure({ resolved: true })] }) } });
	render(<KnownCves />);
	await waitFor(() => expect(screen.getByText(m.KCVE_EMPTY_ALL_RESOLVED)).toBeInTheDocument());
	fireEvent.click(screen.getAllByText(m.KCVE_TILE_RESOLVED)[0]);
	expect(await screen.findByText("CVE-2025-29927")).toBeInTheDocument();
});

it("is loading until the environment ping answers", () => {
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => (selector === getPingStatus ? "pending" : undefined));
	render(<KnownCves />);
	expect(global.fetch).not.toHaveBeenCalled();
});

const imported = (over: Partial<Exposure> = {}): Exposure =>
	exposure({
		advisory: "CVE-2024-4068",
		aliases: ["GHSA-grv7-fg5c-xmjg"],
		title: "Uncontrolled resource consumption in braces",
		severity: "high",
		packages: ["braces"],
		ranges: [["0", "3.0.3"]],
		references: ["https://osv.dev/vulnerability/GHSA-grv7-fg5c-xmjg"],
		protections: { edge: [], sdk: [] },
		assets: [{ ...exposure().assets[0], package: "braces", version: "3.0.2", fixed: "3.0.3", edge: { available: false, reason: "no_patch", mode: "off", viaFlow: false }, sdk: { available: false, reason: "no_patch", mode: "off", viaFlow: false } }],
		origins: ["osv"],
		osv: [{ id: "GHSA-grv7-fg5c-xmjg", source: "ghsa" }],
		cvss: 7.5,
		epss: { score: 0.0012, percentile: 0.45 },
		coverage: "upgrade",
		...over,
	});

describe("public advisory import", () => {
	it("shows KEV, EPSS and CVSS, the coverage of each CVE with the fixed version, and the summary", async () => {
		replies.list = () => ({
			status: 200,
			body: { data: data({ exposures: [exposure({ kev: { dateAdded: "2025-03-24" }, epss: { score: 0.93, percentile: 0.99 }, cvss: 9.1 }), imported()], coverage: { patched: 1, guarded: 0, generic: 0, upgrade: 1, total: 2 } }) },
		});
		render(<KnownCves />);
		await waitFor(() => expect(screen.getByText("CVE-2024-4068")).toBeInTheDocument());
		expect(within(screen.getByRole("table")).getByText(m.KCVE_KEV_BADGE)).toBeInTheDocument();
		expect(screen.getByText(m.KCVE_EPSS(0.93))).toBeInTheDocument();
		expect(screen.getByText(m.KCVE_CVSS(9.1))).toBeInTheDocument();
		expect(within(screen.getByRole("table")).getByText(m.KCVE_COVERAGE_LABEL.upgrade)).toBeInTheDocument();
		expect(screen.getByText(m.KCVE_UPGRADE_TO("3.0.3"))).toBeInTheDocument();
		expect(screen.getByTestId("known-cves-coverage")).toHaveTextContent(m.KCVE_COVERAGE_SUMMARY(1, 0, 1, 2));
		expect(screen.getByTestId("known-cves-import")).toHaveTextContent(m.KCVE_IMPORT_LAST("", 120).split(";")[1].trim());
	});

	it("shows the Metasploit exploit module badge on the row and the attributed detail", async () => {
		const metasploit = { modules: 2, bestRank: 600, noLogin: true, latest: "2024-07-01", names: ["exploit/multi/http/braces_dos", "auxiliary/scanner/http/braces"] };
		replies.list = () => ({ status: 200, body: { data: data({ exposures: [imported({ metasploit }), exposure({ metasploit: { ...metasploit, bestRank: 400, noLogin: false } })] }) } });
		replies.detail = () => ({ status: 200, body: { data: { exposure: imported({ metasploit }), hits: { edge: null, edgeHours: 24, rasp: null, raspDays: 7 }, unavailable: [] } } });
		render(<KnownCves />);
		await waitFor(() => expect(screen.getByText("CVE-2024-4068")).toBeInTheDocument());
		const badge = screen.getByText(m.KCVE_MSF_BADGE(600, true));
		expect(badge).toHaveTextContent("Exploit module available (excellent, pre-auth)");
		expect(badge).toHaveAttribute("title", m.KCVE_MSF_SOURCE);
		expect(screen.getByText(m.KCVE_MSF_BADGE(400, false))).toHaveTextContent("good, post-auth");
		fireEvent.click(screen.getByText("CVE-2024-4068"));
		const detail = await screen.findByTestId("known-cve-detail");
		expect(detail).toHaveTextContent(m.KCVE_MSF_DETAIL(2, 600, true, "2024-07-01"));
		expect(detail).toHaveTextContent(m.KCVE_MSF_MODULES("exploit/multi/http/braces_dos, auxiliary/scanner/http/braces"));
		expect(detail).toHaveTextContent("Metasploit Framework (BSD-3-clause)");
	});

	it("says there is no Metasploit module in the detail when none is known", async () => {
		replies.list = () => ({ status: 200, body: { data: data({ exposures: [imported()] }) } });
		replies.detail = () => ({ status: 200, body: { data: { exposure: imported(), hits: { edge: null, edgeHours: 24, rasp: null, raspDays: 7 }, unavailable: [] } } });
		render(<KnownCves />);
		await waitFor(() => expect(screen.getByText("CVE-2024-4068")).toBeInTheDocument());
		expect(screen.queryByText(/Exploit module available/)).not.toBeInTheDocument();
		fireEvent.click(screen.getByText("CVE-2024-4068"));
		expect(await screen.findByTestId("known-cve-detail")).toHaveTextContent(m.KCVE_NO_MSF);
	});

	it("filters by KEV, coverage and severity, and clears the filters", async () => {
		replies.list = () => ({ status: 200, body: { data: data({ exposures: [exposure({ kev: { dateAdded: null } }), imported()] }) } });
		render(<KnownCves />);
		await waitFor(() => expect(screen.getByText("CVE-2024-4068")).toBeInTheDocument());
		fireEvent.click(screen.getByLabelText(m.KCVE_FILTER_KEV));
		expect(screen.queryByText("CVE-2024-4068")).not.toBeInTheDocument();
		expect(screen.getByText("CVE-2025-29927")).toBeInTheDocument();
		fireEvent.click(screen.getByLabelText(m.KCVE_FILTER_KEV));

		fireEvent.change(screen.getByLabelText(m.KCVE_FILTER_COVERAGE), { target: { value: "upgrade" } });
		expect(screen.queryByText("CVE-2025-29927")).not.toBeInTheDocument();
		expect(screen.getByText("CVE-2024-4068")).toBeInTheDocument();

		fireEvent.change(screen.getByLabelText(m.KCVE_FILTER_SEVERITY, { selector: "select" }), { target: { value: "critical" } });
		expect(screen.getByText(m.KCVE_FILTERED_EMPTY)).toBeInTheDocument();
		fireEvent.click(screen.getAllByRole("button", { name: m.KCVE_CLEAR_FILTERS })[0]);
		expect(screen.getByText("CVE-2025-29927")).toBeInTheDocument();
		expect(screen.getByText("CVE-2024-4068")).toBeInTheDocument();
	});

	it("drills down to the source, the aliases, KEV, EPSS and the references", async () => {
		replies.list = () => ({ status: 200, body: { data: data({ exposures: [imported({ kev: { dateAdded: "2024-06-01" } })] }) } });
		replies.detail = () => ({ status: 200, body: { data: { exposure: imported({ kev: { dateAdded: "2024-06-01" } }), hits: { edge: null, edgeHours: 24, rasp: null, raspDays: 7 }, unavailable: [] } } });
		render(<KnownCves />);
		await waitFor(() => expect(screen.getByText("CVE-2024-4068")).toBeInTheDocument());
		fireEvent.click(screen.getByText("CVE-2024-4068"));
		const detail = await screen.findByTestId("known-cve-detail");
		expect(detail).toHaveTextContent(m.KCVE_ORIGIN_LABEL.osv);
		expect(detail).toHaveTextContent(m.KCVE_OSV_RECORD("GHSA-grv7-fg5c-xmjg", m.KCVE_OSV_DATABASE.ghsa));
		expect(detail).toHaveTextContent(m.KCVE_KEV_LISTED("2024-06-01"));
		expect(detail).toHaveTextContent(m.KCVE_EPSS_DETAIL(0.0012, 0.45));
		expect(detail).toHaveTextContent(m.KCVE_ATTRIBUTION);
		expect(detail).toHaveTextContent("https://osv.dev/vulnerability/GHSA-grv7-fg5c-xmjg");
	});

	it("says when the import has not run yet, is off, or did not finish", async () => {
		replies.list = () => ({ status: 200, body: { data: data({ import: { enabled: true, last: null } }) } });
		const first = render(<KnownCves />);
		await waitFor(() => expect(screen.getByText(m.KCVE_IMPORT_NOT_RUN)).toBeInTheDocument());
		first.unmount();

		replies.list = () => ({ status: 200, body: { data: data({ import: { enabled: false, last: null } }) } });
		const second = render(<KnownCves />);
		await waitFor(() => expect(screen.getByText(m.KCVE_IMPORT_OFF)).toBeInTheDocument());
		second.unmount();

		replies.list = () => ({ status: 200, body: { data: data({ import: { enabled: true, last: { startedAt: "2026-11-20T04:23:00.000Z", finishedAt: null, status: "partial", held: 3 } } }) } });
		render(<KnownCves />);
		await waitFor(() => expect(screen.getByTestId("known-cves-import")).toHaveTextContent(m.KCVE_IMPORT_PARTIAL));
	});

	it("names the public advisories when they could not be read", async () => {
		replies.list = () => ({ status: 200, body: { data: data({ unavailable: ["imported"] }) } });
		render(<KnownCves />);
		await waitFor(() => expect(screen.getByText(m.KCVE_UNAVAILABLE(m.KCVE_PART_LABEL.imported))).toBeInTheDocument());
	});
});

// SHIELD: generic protection — one Protect on the best layer, what it turns on, Edge's class shown only, and the coverage filter.
describe("generic protection", () => {
	const generic = (sdkMode: "off" | "monitor" | "block" = "off", edgeMode: "off" | "monitor" | "block" = "off") =>
		imported({
			advisory: "CVE-2026-1000",
			title: "SQL injection in orm",
			cwe: ["CWE-89"],
			generic: { sdk: ["sql_injection"], edge: [{ group: "942", rules: [] }] },
			coverage: "generic",
			assets: [
				{
					...imported().assets[0],
					package: "orm",
					generic: {
						sdk: { available: true, mode: sdkMode, viaFlow: false, sdkClasses: ["sql_injection"], edgeClasses: [] },
						edge: { available: true, mode: edgeMode, viaFlow: false, sdkClasses: [], edgeClasses: [{ group: "942", rules: [] }] },
					},
				},
			],
		});

	it("offers one Protect on the SDK class, says what it turns on, and sends sdk_class", async () => {
		replies.list = () => ({ status: 200, body: { data: data({ exposures: [generic()], coverage: { patched: 0, guarded: 0, generic: 1, upgrade: 0, total: 1 } }) } });
		replies.protect = () => ({ status: 200, body: { data: { changed: true, mode: "monitor" } } });
		render(<KnownCves />);
		await waitFor(() => expect(screen.getByText("CVE-2026-1000")).toBeInTheDocument());
		expect(screen.getByTestId("known-cves-coverage")).toHaveTextContent(m.KCVE_COVERAGE_SUMMARY(0, 1, 0, 1));
		expect(screen.getByTestId("known-cve-generic-edge")).toHaveTextContent(m.KCVE_EDGE_CLASS("942", []));
		fireEvent.click(screen.getByRole("button", { name: m.KCVE_PROTECT_ARIA(m.KCVE_PROTECT_ACTION, "CVE-2026-1000", "shop") }));
		expect(screen.getByTestId("known-cve-protect-will")).toHaveTextContent(m.KCVE_PROTECT_WILL.sdk_class(m.KCVE_MODE_LABEL.monitor, m.RASP_ATTACK_LABELS.sql_injection));
		fireEvent.click(screen.getByRole("button", { name: m.KCVE_CONFIRM }));
		await waitFor(() => expect((global.fetch as jest.Mock).mock.calls.some(([u]) => String(u).endsWith("/protect"))).toBe(true));
		const sent = JSON.parse((global.fetch as jest.Mock).mock.calls.find(([u]) => String(u).endsWith("/protect"))[1].body);
		expect(sent).toEqual({ advisory: "CVE-2026-1000", asset: "shop", layer: "sdk_class", mode: "monitor" });
	});

	it("offers block as the second step, with confirmBlock", async () => {
		replies.list = () => ({ status: 200, body: { data: data({ exposures: [generic("monitor")] }) } });
		replies.protect = () => ({ status: 200, body: { data: { changed: true, mode: "block" } } });
		render(<KnownCves />);
		await waitFor(() => expect(screen.getByText("CVE-2026-1000")).toBeInTheDocument());
		fireEvent.click(screen.getByRole("button", { name: m.KCVE_PROTECT_ARIA(m.KCVE_PROTECT_BLOCK_ACTION, "CVE-2026-1000", "shop") }));
		expect(screen.getByRole("dialog")).toHaveTextContent(m.KCVE_BLOCK_WARNING.sdk_class);
		fireEvent.click(screen.getByRole("button", { name: m.KCVE_CONFIRM_BLOCK }));
		await waitFor(() => expect((global.fetch as jest.Mock).mock.calls.some(([u]) => String(u).endsWith("/protect"))).toBe(true));
		expect(JSON.parse((global.fetch as jest.Mock).mock.calls.find(([u]) => String(u).endsWith("/protect"))[1].body)).toMatchObject({ layer: "sdk_class", mode: "block", confirmBlock: true });
	});

	it("shows Edge's WAF coverage when the SDK cannot help, and filters by generic", async () => {
		const edgeOnly = generic("off", "block");
		edgeOnly.assets[0].generic!.sdk = { available: false, reason: "no_sdk", mode: "off", viaFlow: false, sdkClasses: ["sql_injection"], edgeClasses: [] };
		replies.list = () => ({ status: 200, body: { data: data({ exposures: [exposure(), edgeOnly] }) } });
		render(<KnownCves />);
		await waitFor(() => expect(screen.getByText("CVE-2026-1000")).toBeInTheDocument());
		expect(screen.getByText(m.KCVE_EDGE_GENERIC_ON(m.KCVE_MODE_LABEL.block, m.KCVE_EDGE_CLASS("942", [])))).toBeInTheDocument();
		fireEvent.change(screen.getByLabelText(m.KCVE_FILTER_COVERAGE), { target: { value: "generic" } });
		expect(screen.queryByText("CVE-2025-29927")).not.toBeInTheDocument();
		expect(screen.getByText("CVE-2026-1000")).toBeInTheDocument();
	});

	it("only says what could protect it without permission", async () => {
		replies.list = () => ({ status: 200, body: { data: data({ exposures: [generic()], canManage: false, canManageEdge: false }) } });
		render(<KnownCves />);
		await waitFor(() => expect(screen.getByText(m.KCVE_PROTECT_AVAILABLE(m.KCVE_LAYER_LABEL.sdk_class))).toBeInTheDocument());
		expect(within(screen.getByRole("table")).queryByRole("button", { name: /Protect/ })).not.toBeInTheDocument();
	});
});

// SHIELD: Known CVEs by fix and the faceted list sidebar.
describe("by fix and facets", () => {
	const two = () =>
		data({
			exposures: [
				exposure(),
				exposure({
					advisory: "CVE-2025-0002",
					severity: "high",
					kev: { dateAdded: "2025-01-01" },
					coverage: "upgrade",
					protections: { edge: [], sdk: [] },
					assets: [{ ...exposure().assets[0], name: "api", edge: { available: false, reason: "no_patch", mode: "off", viaFlow: false }, sdk: { available: false, reason: "no_patch", mode: "off", viaFlow: false } }],
				}),
			],
		});

	it("groups the list by the upgrade that clears it and opens a CVE back in the By CVE view", async () => {
		replies.list = () => ({ status: 200, body: { data: two() } });
		replies.detail = () => ({ status: 200, body: { data: { exposure: two().exposures[1], hits: { edge: null, edgeHours: 24, rasp: null, raspDays: 7 }, unavailable: [] } } });
		render(<KnownCves />);
		await waitFor(() => expect(screen.getByRole("table")).toBeInTheDocument());
		fireEvent.click(screen.getByRole("button", { name: m.KCVE_VIEW_LABELS.fix }));
		const group = await screen.findByTestId("kcve-fix-group");
		expect(group).toHaveTextContent(m.KCVE_FIX_UPGRADE("next", "14.2.25"));
		expect(group).toHaveTextContent(m.KCVE_FIX_CLEARS(2, 1, 2));
		fireEvent.click(within(group).getByRole("button", { expanded: false }));
		fireEvent.click(screen.getByRole("button", { name: m.KCVE_FIX_OPEN_CVE("CVE-2025-0002") }));
		expect(await screen.findByTestId("known-cve-detail")).toBeInTheDocument();
	});

	it("counts each facet from the list read and filters the list on a click", async () => {
		replies.list = () => ({ status: 200, body: { data: two() } });
		render(<KnownCves />);
		await waitFor(() => expect(screen.getByRole("table")).toBeInTheDocument());
		const apps = screen.getByRole("group", { name: m.KCVE_FACET_LABEL.app });
		fireEvent.click(within(apps).getByRole("button", { name: m.FACETS_VALUE_ARIA(m.KCVE_FACET_LABEL.app, "api", 1) }));
		const table = screen.getByRole("table");
		expect(within(table).getByText("CVE-2025-0002")).toBeInTheDocument();
		expect(within(table).queryByText("CVE-2025-29927")).not.toBeInTheDocument();
		// The KEV facet drives the KEV checkbox: one filter, two controls.
		const kev = screen.getByRole("group", { name: m.KCVE_FACET_LABEL.kev });
		fireEvent.click(within(kev).getByRole("button", { name: m.FACETS_VALUE_ARIA(m.KCVE_FACET_LABEL.kev, m.KCVE_KEV_BADGE, 1) }));
		expect((screen.getByLabelText(m.KCVE_FILTER_KEV) as HTMLInputElement).checked).toBe(true);
		fireEvent.click(screen.getAllByRole("button", { name: m.KCVE_CLEAR_FILTERS })[0]);
		expect(within(screen.getByRole("table")).getByText("CVE-2025-29927")).toBeInTheDocument();
	});

	it("links the CVE id to OSV and CISA KEV in a new tab", async () => {
		render(<KnownCves />);
		await waitFor(() => expect(screen.getByRole("table")).toBeInTheDocument());
		const kevLink = within(screen.getByRole("table")).getByRole("link", { name: m.ENRICH_LINK_ARIA(m.ENRICH_SOURCE_LABEL.cisa_kev, "CVE-2025-29927") });
		expect(kevLink).toHaveAttribute("href", "https://www.cisa.gov/known-exploited-vulnerabilities-catalog?search_api_fulltext=CVE-2025-29927");
		expect(kevLink).toHaveAttribute("rel", "noopener noreferrer");
		expect(kevLink).toHaveAttribute("target", "_blank");
	});
});

// SHIELD: Known CVEs — no confusion: the feed notice, code-scan targets not seen running, and Protect agreeing with the cells.
describe("clear about what runs and what the feed gives", () => {
	const generic = { sdk: ["sql_injection"], edge: [], limits: [] } as unknown as Exposure["generic"];
	const off = { available: false, reason: "no_patch" as const, mode: "off" as const, viaFlow: false };
	const asset = (name: string, over: Partial<Exposure["assets"][number]> = {}): Exposure["assets"][number] => ({
		...exposure().assets[0],
		name,
		package: "orm",
		version: "1.1.0",
		fixed: "1.2.0",
		sources: ["code_scan"],
		edge: off,
		sdk: off,
		generic: {
			sdk: { available: true, mode: "block", viaFlow: false, sdkClasses: ["sql_injection"], edgeClasses: [] },
			edge: { available: false, reason: "no_class", mode: "off", viaFlow: false, sdkClasses: [], edgeClasses: [] },
		},
		deployment: "running",
		sdkRunning: true,
		...over,
	});
	const codeOnly = asset("servflo-automation", {
		deployment: "code_only",
		sdkRunning: false,
		generic: {
			sdk: { available: false, reason: "not_running", mode: "off", viaFlow: false, sdkClasses: ["sql_injection"], edgeClasses: [] },
			edge: { available: false, reason: "no_class", mode: "off", viaFlow: false, sdkClasses: [], edgeClasses: [] },
		},
	});
	const cve = (assets: Exposure["assets"]) => exposure({ advisory: "CVE-2026-1000", title: "SQL injection in orm", protections: { edge: [], sdk: [] }, coverage: "generic", generic, assets });

	it("says once at the top that CVE-specific patches need the feed, and how an admin turns it on", async () => {
		replies.list = () => ({ status: 200, body: { data: data({ feedSetup: { state: "off", pull: false, builtIn: { edgePacks: 3, sdkRules: 2 } } }) } });
		render(<KnownCves />);
		const note = await screen.findByTestId("known-cves-feed-notice");
		expect(note).toHaveTextContent(m.KCVE_FEED_TITLE);
		expect(note).toHaveTextContent(m.KCVE_FEED_OFF(3, 2));
		expect(note).toHaveTextContent(m.KCVE_FEED_HOW);
		expect(screen.getAllByTestId("known-cves-feed-notice")).toHaveLength(1);
	});

	it("shows no feed notice when the feed is in force", async () => {
		replies.list = () => ({ status: 200, body: { data: data({ feed: { version: "7", publishedAt: "2026-11-30T00:00:00Z" }, feedSetup: { state: "on", pull: true, builtIn: { edgePacks: 3, sdkRules: 2 } } }) } });
		render(<KnownCves />);
		await waitFor(() => expect(screen.getByText("CVE-2025-29927")).toBeInTheDocument());
		expect(screen.queryByTestId("known-cves-feed-notice")).not.toBeInTheDocument();
	});

	it("shows a service running the SDK as protected by its SDK checks, never as not reported by the SDK", async () => {
		replies.list = () => ({ status: 200, body: { data: data({ exposures: [cve([asset("base316-api")])], coverage: { patched: 0, guarded: 0, generic: 1, upgrade: 0, total: 1 } }) } });
		render(<KnownCves />);
		await waitFor(() => expect(screen.getByRole("table")).toBeInTheDocument());
		expect(screen.getByText(m.KCVE_PROTECTED(m.KCVE_LAYER_LABEL.sdk_class, m.KCVE_MODE_LABEL.block))).toBeInTheDocument();
		expect(screen.queryByText(m.KCVE_LAYER_UNAVAILABLE.no_sdk)).not.toBeInTheDocument();
		expect(screen.queryByText(m.KCVE_NOTHING_TO_PROTECT)).not.toBeInTheDocument();
		expect(screen.queryByTestId("known-cves-code-only")).not.toBeInTheDocument();
	});

	it("hides code-scan targets not seen running by default, says so, and marks them when shown", async () => {
		replies.list = () => ({ status: 200, body: { data: data({ exposures: [cve([asset("base316-api"), codeOnly])], coverage: { patched: 0, guarded: 0, generic: 1, upgrade: 0, total: 1 } }) } });
		render(<KnownCves />);
		await waitFor(() => expect(screen.getByRole("table")).toBeInTheDocument());
		const notice = screen.getByTestId("known-cves-code-only");
		expect(notice).toHaveTextContent(m.KCVE_CODE_ONLY_HIDDEN(1, ["servflo-automation"]));
		expect(within(screen.getByRole("table")).queryByText("servflo-automation")).not.toBeInTheDocument();

		fireEvent.click(within(notice).getByRole("button", { name: m.KCVE_CODE_ONLY_SHOW }));
		const table = screen.getByRole("table");
		expect(within(table).getByText("servflo-automation")).toBeInTheDocument();
		// The app column, Edge and SDK each say it once; nothing says "Not behind Edge" or "SDK not installed".
		expect(within(table).getAllByText(m.KCVE_CODE_ONLY_BADGE)).toHaveLength(3);
		expect(within(table).queryByText(m.KCVE_LAYER_UNAVAILABLE.not_behind_edge)).not.toBeInTheDocument();
		expect(within(table).queryByText(m.KCVE_LAYER_UNAVAILABLE.no_sdk)).not.toBeInTheDocument();
		expect(within(table).getByTestId("known-cve-not-running")).toHaveTextContent(m.KCVE_NOT_RUNNING_PROTECT);
		expect(screen.getByTestId("known-cves-code-only")).toHaveTextContent(m.KCVE_CODE_ONLY_SHOWN(1));
	});
});
