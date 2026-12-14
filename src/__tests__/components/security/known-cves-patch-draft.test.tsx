/**
 * @jest-environment jsdom
 *
 * SHIELD: virtual patching — "Draft a patch" on Known CVEs: offered only for
 * an open upgrade-only CVE with a CVE id; the drawer lists the drafts, drafts
 * with an optional PoC, shows notes, rules, test results and the model's
 * answer as text, explains a not-request-shaped answer, approves or rejects,
 * and covers loading, empty, error and disabled states.
 */
jest.mock("@/utils/api", () => ({ getRequestHeaders: (h?: Record<string, string>) => ({ ...(h || {}) }) }));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import PatchDraftButton from "@/components/(playground)/security/known-cves/patch-draft";
import getMessage from "@/constants/messages";
import type { DraftView } from "@/lib/security/patch-feed/draft-store";
import type { Exposure } from "@/lib/security/patch-feed/exposure";

const m = getMessage();
const CVE = "CVE-2024-39338";

const exposure = (over: Partial<Exposure> = {}): Exposure =>
	({
		advisory: CVE,
		aliases: [],
		title: "axios SSRF",
		severity: "high",
		ecosystem: "npm",
		packages: ["axios"],
		ranges: [["1.3.2", "1.7.4"]],
		references: [],
		protections: { edge: [], sdk: [] },
		assets: [],
		resolved: false,
		firstSeen: "2026-11-01T00:00:00.000Z",
		lastSeen: "2026-11-20T00:00:00.000Z",
		origins: ["bundled"],
		osv: [],
		cvss: null,
		kev: null,
		epss: null,
		coverage: "upgrade",
		...over,
	}) as Exposure;

const draft = (over: Partial<DraftView> = {}): DraftView => ({
	id: "ckdraft000000000000000001",
	advisory: CVE,
	cve: CVE,
	status: "draft",
	notes: "Absolute URL in a forwarded host.",
	requestShaped: true,
	edgePack: { id: "org-0a1b2c3d", cve: CVE, rules: [`SecRule REQUEST_HEADERS:x-forwarded-host "@rx ^https?://" "id:88991001,phase:1,deny,status:403,log"`], hits: [{ path: "/proxy" }], misses: [{ path: "/ok" }] },
	sdkRule: { id: "vp.org.0a1b2c3d", title: "axios SSRF", cves: [CVE], severity: "high", action: "monitor", match: [{ target: "header:x-forwarded-host", op: "regex", value: "^https?://" }] },
	tests: {
		engine: "preview",
		passed: true,
		ranAt: "2026-11-24T00:00:00.000Z",
		edge: { ran: true, ok: true, errors: [], samples: [{ kind: "hit", index: 0, matched: true, ok: true }, { kind: "miss", index: 0, matched: false, ok: true }] },
		sdk: { ran: true, ok: true, errors: [], samples: [{ kind: "hit", index: 0, matched: true, ok: true }, { kind: "miss", index: 0, matched: false, ok: true }] },
	},
	error: null,
	model: "claude-opus-5-5",
	rawAnswer: '{"notes":"<img src=x onerror=alert(1)>"}',
	pocProvided: false,
	createdAt: "2026-11-24T00:00:00.000Z",
	decidedAt: null,
	approvable: true,
	...over,
});

let drafts: DraftView[];
let listStatus: number;
beforeEach(() => {
	drafts = [draft()];
	listStatus = 200;
	global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
		const u = String(url);
		if (u.endsWith("/decide")) return { ok: true, status: 200, json: async () => ({ data: { ...drafts[0], status: "approved" } }) } as Response;
		if (init?.method === "POST") return { ok: true, status: 201, json: async () => ({ data: drafts[0] }) } as Response;
		return { ok: listStatus < 400, status: listStatus, json: async () => (listStatus < 400 ? { data: { drafts } } : {}) } as Response;
	}) as unknown as typeof fetch;
});

const open = () => fireEvent.click(screen.getByRole("button", { name: m.KCVE_DRAFT_BUTTON_ARIA(CVE) }));

it("is offered only for an open, upgrade-only CVE with a CVE id", () => {
	const { rerender } = render(<PatchDraftButton exposure={exposure()} canManage canManageEdge frozen={false} onChanged={jest.fn()} />);
	expect(screen.getByRole("button", { name: m.KCVE_DRAFT_BUTTON_ARIA(CVE) })).toBeInTheDocument();
	rerender(<PatchDraftButton exposure={exposure({ coverage: "patched" })} canManage canManageEdge frozen={false} onChanged={jest.fn()} />);
	expect(screen.queryByText(m.KCVE_DRAFT_BUTTON)).not.toBeInTheDocument();
	rerender(<PatchDraftButton exposure={exposure({ advisory: "GHSA-aaaa-bbbb-cccc" })} canManage canManageEdge frozen={false} onChanged={jest.fn()} />);
	expect(screen.queryByText(m.KCVE_DRAFT_BUTTON)).not.toBeInTheDocument();
	// A patch that came from a draft can be reviewed (and withdrawn).
	rerender(<PatchDraftButton exposure={exposure({ coverage: "patched", protections: { edge: [{ id: "org-0a1b2c3d", ruleIds: [], messages: [] }], sdk: [] } })} canManage canManageEdge frozen={false} onChanged={jest.fn()} />);
	expect(screen.getByText(m.KCVE_DRAFT_REVIEW_BUTTON)).toBeInTheDocument();
});

it("shows the draft's notes, rules, tests and the model's answer as text, and approves it", async () => {
	const onChanged = jest.fn();
	render(<PatchDraftButton exposure={exposure()} canManage canManageEdge frozen={false} onChanged={onChanged} />);
	open();
	await waitFor(() => expect(screen.getByTestId("patch-draft")).toBeInTheDocument());
	expect(screen.getByText(m.KCVE_DRAFT_STATUS_LABEL.draft)).toBeInTheDocument();
	expect(screen.getByText("Absolute URL in a forwarded host.")).toBeInTheDocument();
	expect(screen.getByText(m.KCVE_DRAFT_EDGE_PACK("org-0a1b2c3d"))).toBeInTheDocument();
	expect(screen.getByText(m.KCVE_DRAFT_ENGINE.preview)).toBeInTheDocument();
	expect(screen.getByText(m.KCVE_DRAFT_TESTS_PASSED)).toBeInTheDocument();
	expect(screen.getAllByText(m.KCVE_DRAFT_TEST_ROW("hit", 0))).toHaveLength(2);
	// Escaped, never markup.
	expect(screen.getByText('{"notes":"<img src=x onerror=alert(1)>"}')).toBeInTheDocument();
	expect(document.querySelector("img")).toBeNull();

	fireEvent.click(screen.getByRole("button", { name: m.KCVE_DRAFT_APPROVE }));
	await waitFor(() => expect(screen.getByText(m.KCVE_DRAFT_APPROVED_NOTICE)).toBeInTheDocument());
	const call = (global.fetch as jest.Mock).mock.calls.find(([u]) => String(u).endsWith("/decide"));
	expect(JSON.parse(call[1].body)).toEqual({ id: drafts[0].id, decision: "approve" });
	// The list reloads once the drawer closes.
	expect(onChanged).not.toHaveBeenCalled();
	fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
	await waitFor(() => expect(onChanged).toHaveBeenCalled());
});

it("drafts with a pasted PoC", async () => {
	drafts = [];
	render(<PatchDraftButton exposure={exposure()} canManage canManageEdge frozen={false} onChanged={jest.fn()} />);
	open();
	await waitFor(() => expect(screen.getByText(m.KCVE_DRAFT_EMPTY)).toBeInTheDocument());
	fireEvent.change(screen.getByLabelText(m.KCVE_DRAFT_POC_LABEL), { target: { value: "GET /proxy HTTP/1.1" } });
	fireEvent.click(screen.getByRole("button", { name: m.KCVE_DRAFT_RUN }));
	await waitFor(() => expect(screen.getByText(m.KCVE_DRAFT_READY_NOTICE)).toBeInTheDocument());
	const call = (global.fetch as jest.Mock).mock.calls.find(([, init]) => init?.method === "POST");
	expect(JSON.parse(call[1].body)).toEqual({ advisory: CVE, poc: "GET /proxy HTTP/1.1" });
});

it("adds a compiled pack: refuses text that is not JSON, posts the pack and shows where it came from", async () => {
	drafts = [];
	render(<PatchDraftButton exposure={exposure()} canManage canManageEdge frozen={false} onChanged={jest.fn()} />);
	open();
	await waitFor(() => expect(screen.getByText(m.KCVE_DRAFT_EMPTY)).toBeInTheDocument());
	const add = screen.getByRole("button", { name: m.KCVE_COMPILED_RUN });
	expect(add).toBeDisabled();
	const box = screen.getByLabelText(m.KCVE_COMPILED_LABEL);
	fireEvent.change(box, { target: { value: "{not json" } });
	fireEvent.click(add);
	expect(await screen.findByText(m.KCVE_COMPILED_NOT_JSON)).toBeInTheDocument();
	expect((global.fetch as jest.Mock).mock.calls.some(([u]) => String(u).endsWith("/compiled"))).toBe(false);

	const pack = { edgePacks: [{ id: "nuclei-cve-2024-39338", cve: CVE, rules: [], hits: [], misses: [] }] };
	drafts = [draft({ model: "nuclei-compiler", notes: "CVE-2024-39338", sdkRule: null, rawAnswer: "", tests: { engine: "coraza", passed: true, ranAt: "", edge: { ran: true, ok: true, errors: [], samples: [] }, sdk: null } })];
	fireEvent.change(box, { target: { value: JSON.stringify(pack) } });
	fireEvent.click(add);
	await waitFor(() => expect(screen.getByText(m.KCVE_COMPILED_READY_NOTICE)).toBeInTheDocument());
	const call = (global.fetch as jest.Mock).mock.calls.find(([u]) => String(u).endsWith("/compiled"));
	expect(call[1].method).toBe("POST");
	expect(JSON.parse(call[1].body)).toEqual({ advisory: CVE, pack });
	await waitFor(() => expect(screen.getByText(m.KCVE_COMPILED_FROM("CVE-2024-39338"))).toBeInTheDocument());
	expect(screen.queryByText(m.KCVE_DRAFT_NOTES)).not.toBeInTheDocument();
	expect(screen.getByText(m.KCVE_DRAFT_ENGINE.coraza)).toBeInTheDocument();
});

it("explains a draft that is not request-shaped, and a refused answer, with nothing to approve", async () => {
	drafts = [draft({ id: "ckdraft000000000000000002", requestShaped: false, edgePack: null, sdkRule: null, tests: { engine: "none", edge: null, sdk: null, passed: false, ranAt: "" }, approvable: false }), draft({ id: "ckdraft000000000000000003", error: "edge_pack.disruptive", edgePack: null, sdkRule: null, tests: null, approvable: false })];
	render(<PatchDraftButton exposure={exposure()} canManage canManageEdge frozen={false} onChanged={jest.fn()} />);
	open();
	await waitFor(() => expect(screen.getByText(m.KCVE_DRAFT_NOT_REQUEST_SHAPED)).toBeInTheDocument());
	expect(screen.getByText(m.KCVE_DRAFT_REFUSED("edge_pack.disruptive"))).toBeInTheDocument();
	for (const b of screen.getAllByRole("button", { name: m.KCVE_DRAFT_APPROVE })) expect(b).toBeDisabled();
});

it("is read-only without permission or during a freeze, and says when the drafts cannot be loaded", async () => {
	render(<PatchDraftButton exposure={exposure()} canManage={false} canManageEdge={false} frozen={false} onChanged={jest.fn()} />);
	listStatus = 500;
	open();
	expect(screen.getByText(m.KCVE_DRAFT_DISABLED)).toBeInTheDocument();
	expect(screen.getByRole("button", { name: m.KCVE_DRAFT_RUN })).toBeDisabled();
	await waitFor(() => expect(screen.getByText(m.KCVE_DRAFT_LOAD_FAILED)).toBeInTheDocument());
	expect(screen.queryByRole("button", { name: m.KCVE_DRAFT_APPROVE })).not.toBeInTheDocument();
});
