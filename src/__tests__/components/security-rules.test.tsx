/** @jest-environment jsdom */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import SecurityRules from "@/components/(playground)/security/rules/security-rules";
import RulesSettings from "@/components/(playground)/security/rules/rules-settings";
import * as en from "@/constants/messages/en";
import type { RulesView } from "@/lib/security/rules/view";

// SHIELD: security rules engine — the Rules page opens the editor, adds a
// rule to the draft, reorders, and saves the whole set with the hash it
// loaded; a save that needs a RASP setting changed shows exactly what and
// saves only once confirmed; imported expression rules show as written;
// response rules' active blocks show read-through with their rule.

jest.mock("next/link", () => ({ __esModule: true, default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

const RULE = {
	id: "sqli",
	name: "Block SQL injection",
	enabled: true,
	threat: { kind: "attack", category: "sql_injection" },
	source: { kind: "any" },
	target: { apps: [], paths: [], methods: [] },
	action: { type: "block" },
	enforcedAt: "auto",
	note: "",
	changedAt: "2026-11-18T10:00:00.000Z",
	changedByUserId: "u1",
} as const;

const VIEW: RulesView = {
	set: { rules: [RULE as unknown as RulesView["set"]["rules"][number]], groups: { packs: {}, crawlerVerify: null } },
	version: 3,
	hash: "a".repeat(64),
	updatedAt: "2026-11-18T10:00:00.000Z",
	people: { u1: "admin@example.com" },
	compiled: [
		{
			id: "sqli",
			edge: { layer: "edge", status: "report_only", notes: [{ code: "edge_waf_mode" }], outputs: [] },
			rasp: [{ app: "base316-api", layer: "rasp", status: "enforced", notes: [], outputs: [{ code: "rasp_attack_mode", value: "sql_injection block" }] }],
			sdkGuard: { layer: "sdk_guard", status: "not_applicable", notes: [], outputs: [] },
			network: { layer: "network", status: "not_applicable", notes: [], outputs: [] },
		},
	],
	order: [{ ruleId: "sqli", layer: "rasp", phase: "custom_rule", position: 1 }],
	readThrough: [
		{ key: "response:a1", source: "response_rule", kind: "response_block", layer: "edge", name: "Login flood", match: "198.51.100.9", action: "block", enabled: true, responseRuleId: "rr1", expiresAt: "2026-11-18T11:00:00.000Z" },
	],
	apps: [{ name: "base316-api", routes: ["api"], rasp: { active: true, enabled: true, mode: "monitor", attacks: {} }, edgeModes: { api: null } }],
	edge: { defaults: { enabled: null, mode: null, paranoiaLevel: null, inboundThreshold: null }, instances: { active: 1, total: 1 } },
	packs: [],
	crawlerVerify: { inSettings: null, override: null },
	raspDefaults: { mode: "monitor", attacks: {} },
	changeControl: { requireApproval: false, commentMode: "off", frozen: false },
	canManage: true,
	canReadRasp: true,
	unavailable: [],
	importPending: false,
};

let calls: { url: string; method: string; body: unknown }[] = [];
beforeEach(() => {
	calls = [];
	global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
		calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
		const data = url.endsWith("/hits") ? { window: { start: "", end: "" }, rules: { sqli: { edge: 12, rasp: 3, reported: 0 } }, raspRules: {}, unavailable: [] } : init?.method === "PUT" ? { version: 4, hash: "b".repeat(64) } : VIEW;
		return { ok: true, status: 200, json: async () => data };
	}) as unknown as typeof fetch;
});

it("shows every rule in one table, with where it is enforced, its hits and the read-through rows", async () => {
	await act(async () => {
		render(<SecurityRules initialApp={null} />);
	});
	expect((await screen.findAllByText("Block SQL injection")).length).toBeGreaterThan(0);
	expect(screen.getByText(en.SR_HITS_EDGE(12) + " · " + en.SR_HITS_RASP(3))).toBeTruthy();
	expect(screen.getAllByText("198.51.100.9").length).toBeGreaterThan(0);
	expect(screen.getByText(en.SR_FROM_RESPONSE_RULE("Login flood"))).toBeTruthy();
	expect(screen.getByText(en.SR_READ_THROUGH_LABELS.response_rule).closest("a")?.getAttribute("href")).toBe("/security/rules?trigger=threshold&rule=rr1");
	fireEvent.click(screen.getByRole("button", { name: "Block SQL injection" }));
	expect(screen.getByText(en.SR_NOTES.edge_waf_mode)).toBeTruthy();
});

it("adds a rule through the editor, moves it up, and saves the set with the hash it loaded", async () => {
	await act(async () => {
		render(<SecurityRules initialApp={null} />);
	});
	await screen.findAllByText("Block SQL injection");
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: en.SR_ADD_RULE }));
	});
	const dialog = await screen.findByRole("dialog", { name: en.SR_ADD_RULE });
	fireEvent.change(within(dialog).getByRole("textbox", { name: new RegExp(`^${en.SR_FIELD_NAME}`) }), { target: { value: "Scanner exception" } });
	fireEvent.change(within(dialog).getByLabelText(en.SR_FIELD_SOURCE), { target: { value: "cidr" } });
	fireEvent.change(within(dialog).getByLabelText(en.SR_FIELD_CIDRS), { target: { value: "10.20.0.0/16" } });
	fireEvent.change(within(dialog).getByDisplayValue(en.SR_ACTION_LABELS.block), { target: { value: "allow" } });
	await act(async () => {
		fireEvent.click(within(dialog).getByRole("button", { name: en.SR_APPLY_ADD }));
	});
	expect(screen.getByText(en.SR_UNSAVED)).toBeTruthy();
	const up = screen.getAllByRole("button", { name: en.SR_MOVE_UP });
	await act(async () => {
		fireEvent.click(up[1]);
	});
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: en.SR_SAVE }));
	});
	const put = calls.find((c) => c.method === "PUT");
	expect(put?.url).toBe("/api/security/rules");
	const body = put?.body as { baseHash: string; rules: { name: string; source: unknown; action: unknown }[] };
	expect(body.baseHash).toBe("a".repeat(64));
	expect(body.rules.map((r) => r.name)).toEqual(["Scanner exception", "Block SQL injection"]);
	expect(body.rules[0]).toMatchObject({ source: { kind: "cidr", cidrs: ["10.20.0.0/16"] }, action: { type: "allow" } });
});

it("is read-only for someone who may not manage rules", async () => {
	const view = { ...VIEW, canManage: false };
	global.fetch = jest.fn(async (url: string) => ({ ok: true, status: 200, json: async () => (url.endsWith("/hits") ? { rules: {}, raspRules: {}, unavailable: [] } : view) })) as unknown as typeof fetch;
	await act(async () => {
		render(<SecurityRules initialApp={null} />);
	});
	await screen.findByText(en.SR_READ_ONLY);
	expect((screen.getByRole("button", { name: en.SR_ADD_RULE }) as HTMLButtonElement).disabled).toBe(true);
});

it("a save that needs a RASP setting changed says exactly what happens, and saves only once confirmed", async () => {
	const changes = [{ app: "base316-app", attack: "custom_rule", from: "monitor", to: "block", ruleIds: ["sqli"], startsBlocking: [{ id: "sqli", name: "Block SQL injection" }, { id: "admin-block", name: "Block admin from outside" }] }];
	global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
		const body = init?.body ? JSON.parse(String(init.body)) : undefined;
		calls.push({ url, method: init?.method ?? "GET", body });
		if (init?.method === "PUT" && !body?.confirmSettingChanges) return { ok: false, status: 409, json: async () => ({ err: en.SR_CONFIRM_REQUIRED, code: "confirm_setting_changes", settingChanges: changes, digest: "d".repeat(64) }) };
		if (init?.method === "PUT") return { ok: true, status: 200, json: async () => ({ version: 4, hash: "b".repeat(64), settingChanges: [{ app: "base316-app", attack: "custom_rule", from: "monitor", to: "block" }] }) };
		return { ok: true, status: 200, json: async () => (url.endsWith("/hits") ? { rules: {}, raspRules: {}, unavailable: [] } : VIEW) };
	}) as unknown as typeof fetch;
	await act(async () => {
		render(<SecurityRules initialApp={null} />);
	});
	await screen.findAllByText("Block SQL injection");
	await act(async () => {
		fireEvent.click(screen.getAllByRole("switch", { name: en.SR_COL_ENABLED })[0]);
	});
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: en.SR_SAVE }));
	});
	const dialog = await screen.findByRole("alertdialog");
	expect(within(dialog).getByText(en.SR_CONFIRM_CUSTOM_CHANGE("base316-app", "monitor", "block"))).toBeTruthy();
	expect(within(dialog).getByText(en.SR_CONFIRM_STARTS_BLOCKING(2))).toBeTruthy();
	expect(within(dialog).getByText("Block admin from outside")).toBeTruthy();
	expect(calls.filter((c) => c.method === "PUT")).toHaveLength(1);
	await act(async () => {
		fireEvent.click(within(dialog).getByRole("button", { name: en.SR_CONFIRM_SAVE }));
	});
	const puts = calls.filter((c) => c.method === "PUT");
	expect(puts).toHaveLength(2);
	expect((puts[1].body as { confirmSettingChanges: string }).confirmSettingChanges).toBe("d".repeat(64));
});

it("shows an imported RASP expression as written, editable only once asked", async () => {
	const imported = { ...RULE, id: "admin-block", name: "Block admin from outside", threat: { kind: "rasp_expression", expression: 'request.path.startsWith("/admin")', raspId: "admin-block" }, enforcedAt: "rasp" };
	const view = { ...VIEW, set: { ...VIEW.set, rules: [imported as unknown as RulesView["set"]["rules"][number]] }, compiled: [] };
	global.fetch = jest.fn(async (url: string) => ({ ok: true, status: 200, json: async () => (url.endsWith("/hits") ? { rules: {}, raspRules: {}, unavailable: [] } : view) })) as unknown as typeof fetch;
	await act(async () => {
		render(<SecurityRules initialApp={null} />);
	});
	await screen.findAllByText("Block admin from outside");
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: en.SR_EDIT_RULE }));
	});
	const dialog = await screen.findByRole("dialog", { name: en.SR_EDIT_RULE });
	expect(within(dialog).getByText(en.SR_RAW_HINT_RASP)).toBeTruthy();
	expect(within(dialog).queryByRole("textbox", { name: en.SR_FIELD_EXPRESSION })).toBeNull();
	expect(within(dialog).queryByLabelText(en.SR_FIELD_SOURCE)).toBeNull();
	await act(async () => {
		fireEvent.click(within(dialog).getByRole("button", { name: en.SR_EDIT_AS_EXPRESSION }));
	});
	expect((within(dialog).getByRole("textbox", { name: en.SR_FIELD_EXPRESSION }) as HTMLTextAreaElement).value).toBe('request.path.startsWith("/admin")');
});

// SHIELD: identity-aware access — a sign-in rule some Edge instances cannot enforce.
it("names the Edge instances that cannot enforce sign-in, saves only once acknowledged, and keeps warning", async () => {
	const calls: { method: string; body: unknown }[] = [];
	const instances = [{ id: "e1", name: "edge-old", version: "1.0.12", reason: "old_version", routes: ["web"] }];
	const gaps = [{ ruleId: "sqli", ruleName: "Block SQL injection", instances }];
	global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
		const body = init?.body ? JSON.parse(String(init.body)) : undefined;
		calls.push({ method: init?.method ?? "GET", body });
		if (init?.method === "PUT" && !body?.acknowledgeSignInGaps) return { ok: false, status: 409, json: async () => ({ err: "x", code: "edge_cannot_enforce_sign_in", gaps, instances, digest: "g".repeat(64) }) };
		if (init?.method === "PUT") return { ok: true, status: 200, json: async () => ({ version: 4, hash: "b".repeat(64) }) };
		return { ok: true, status: 200, json: async () => (url.endsWith("/hits") ? { rules: {}, raspRules: {}, unavailable: [] } : { ...VIEW, signInGaps: gaps }) };
	}) as unknown as typeof fetch;
	await act(async () => {
		render(<SecurityRules initialApp={null} />);
	});
	expect(await screen.findByText(en.SR_SIGN_IN_GAPS_BANNER(1, 1))).toBeTruthy();
	await act(async () => {
		fireEvent.click(screen.getAllByRole("switch", { name: en.SR_COL_ENABLED })[0]);
	});
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: en.SR_SAVE }));
	});
	const dialog = await screen.findByRole("alertdialog");
	expect(within(dialog).getByText(en.SR_SIGN_IN_GAPS_INSTANCE("edge-old", "1.0.12", en.SR_SIGN_IN_GAPS_REASONS.old_version))).toBeTruthy();
	await act(async () => {
		fireEvent.click(within(dialog).getByRole("button", { name: en.SR_SIGN_IN_GAPS_CONFIRM }));
	});
	const puts = calls.filter((c) => c.method === "PUT");
	expect(puts).toHaveLength(2);
	expect((puts[1].body as { acknowledgeSignInGaps: string }).acknowledgeSignInGaps).toBe("g".repeat(64));
});

// SHIELD: network layer — port rules show their layer and need a connector; Layer settings has the dry run.
it("shows a port rule at the network layer, and says it needs a cloud firewall connector", async () => {
	const port = { ...RULE, id: "ssh", name: "SSH from the office", threat: { kind: "port", protocol: "tcp", fromPort: 22, toPort: 22 }, source: { kind: "cidr", cidrs: ["198.51.100.0/24"] }, action: { type: "allow" } };
	const view: RulesView = {
		...VIEW,
		set: { ...VIEW.set, rules: [port as unknown as RulesView["set"]["rules"][number]] },
		compiled: [
			{
				id: "ssh",
				edge: { layer: "edge", status: "not_applicable", notes: [], outputs: [] },
				rasp: [],
				sdkGuard: { layer: "sdk_guard", status: "not_applicable", notes: [], outputs: [] },
				network: { layer: "network", status: "not_enforced", notes: [{ code: "network_no_connector" }], outputs: [{ code: "network_ingress", value: "tcp 22 198.51.100.0/24" }] },
			},
		],
		network: { attached: false, binding: null, desired: [{ protocol: "tcp", fromPort: 22, toPort: 22, cidr: "198.51.100.0/24", description: "shield360 rule ssh" }], plan: null },
	};
	const { emptyEdgeWaf } = await import("@/lib/platform/edge/waf-settings");
	global.fetch = jest.fn(async (url: string) => ({
		ok: true,
		status: 200,
		json: async () =>
			url.endsWith("/hits")
				? { window: { start: "", end: "" }, rules: {}, raspRules: {}, unavailable: [] }
				: url.includes("/api/edge/settings")
					? { waf: emptyEdgeWaf() }
					: url.includes("/rasp/defaults")
						? { data: { defaults: { mode: "monitor", attacks: {}, iast: false } } }
						: view,
	})) as unknown as typeof fetch;
	await act(async () => {
		render(<SecurityRules initialApp={null} />);
	});
	await screen.findAllByText("SSH from the office");
	// SHIELD: one rules engine — the When column names the port and protocol.
	expect(screen.getByText(`${en.SR_THREAT_LABELS.port} ${en.SR_PORT_TEXT("tcp", 22, 22)}`)).toBeTruthy();
	expect(screen.getAllByText(en.SR_LAYER_LABELS.network).length).toBeGreaterThan(0);
	// The security-group row: not installed until a connector is attached.
	expect(screen.getByText(en.SR_ROW_STATUS_LABELS.not_installed)).toBeTruthy();
	expect(screen.getByText(en.SR_NEEDS.network)).toBeTruthy();
	fireEvent.change(screen.getByLabelText(en.SR_FILTER_STATUS), { target: { value: "enforced" } });
	expect(screen.queryByText("SSH from the office")).toBeNull();
	fireEvent.change(screen.getByLabelText(en.SR_FILTER_STATUS), { target: { value: "nowhere" } });
	expect(screen.getAllByText("SSH from the office").length).toBeGreaterThan(0);
	fireEvent.change(screen.getByLabelText(en.SR_FILTER_STATUS), { target: { value: "all" } });
	fireEvent.click(screen.getByRole("button", { name: "SSH from the office" }));
	expect(screen.getByText(en.SR_NOTES.network_no_connector)).toBeTruthy();
	expect(screen.getAllByText(en.SR_NOTES.network_http_only)).toHaveLength(2);
	// SHIELD: one rules engine — the layer settings are in the hub's Protection settings now.
	await act(async () => {
		render(<RulesSettings view={view} app={null} canEdit onSaved={jest.fn()} />);
	});
	expect(screen.getByText(en.SR_NETWORK_NEEDS_CONNECTOR)).toBeTruthy();
	expect(screen.getByText(en.SR_NETWORK_WOULD_WRITE)).toBeTruthy();
	expect(screen.getByText("shield360 rule ssh")).toBeTruthy();
});

// SHIELD: the table reads like a security group, with each row's status, and the editor's presets.
it("reads like a security group entry, with the row's status and the layers a rule needs", async () => {
	const missing: RulesView = {
		...VIEW,
		edge: { ...VIEW.edge, instances: { active: 0, total: 0 } },
		compiled: [{ ...VIEW.compiled[0], rasp: [{ ...VIEW.compiled[0].rasp[0], notes: [{ code: "rasp_not_reporting" }] }] }],
	};
	global.fetch = jest.fn(async (url: string) => ({ ok: true, status: 200, json: async () => (url.endsWith("/hits") ? { window: { start: "", end: "" }, rules: {}, raspRules: {}, unavailable: [] } : missing) })) as unknown as typeof fetch;
	await act(async () => {
		render(<SecurityRules initialApp={null} />);
	});
	await screen.findAllByText("Block SQL injection");
	for (const col of [en.SR_COL_PRIORITY, en.SR_COL_WHEN, en.SR_COL_TRIGGER, en.SR_COL_FROM, en.SR_COL_THEN, en.SR_COL_FOR, en.SR_COL_MODE, en.SR_COL_WORKS_AT, en.SR_COL_STATUS]) expect(screen.getByRole("columnheader", { name: col })).toBeTruthy();
	expect(screen.getByText(en.SR_SG_ANYWHERE)).toBeTruthy();
	expect(screen.getByText(en.SR_ROW_STATUS_LABELS.not_installed)).toBeTruthy();
	expect(screen.getByText(en.SR_NEEDS.edge)).toBeTruthy();
	expect(screen.getByText(en.SR_NEEDS.rasp)).toBeTruthy();
	fireEvent.change(screen.getByLabelText(en.SR_FILTER_STATUS), { target: { value: "enforced" } });
	expect(screen.queryByText(en.SR_ROW_STATUS_LABELS.not_installed)).toBeNull();
	fireEvent.change(screen.getByLabelText(en.SR_FILTER_STATUS), { target: { value: "nowhere" } });
	expect(screen.getByText(en.SR_ROW_STATUS_LABELS.not_installed)).toBeTruthy();
});

it("the allow-mine-block-the-rest preset adds an exception and a block for everyone else below it", async () => {
	await act(async () => {
		render(<SecurityRules initialApp={null} />);
	});
	await screen.findAllByText("Block SQL injection");
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: en.SR_ADD_RULE }));
	});
	const dialog = await screen.findByRole("dialog", { name: en.SR_ADD_RULE });
	fireEvent.change(within(dialog).getByRole("textbox", { name: new RegExp(`^${en.SR_FIELD_NAME}`) }), { target: { value: "Office SQLi" } });
	fireEvent.click(within(dialog).getByRole("button", { name: en.SR_PRESET_LABELS.allow_mine_block_rest }));
	fireEvent.change(within(dialog).getByLabelText(en.SR_FIELD_CIDRS), { target: { value: "10.20.0.0/16" } });
	expect(within(dialog).getByText(en.SR_PAIR_NOTE)).toBeTruthy();
	await act(async () => {
		fireEvent.click(within(dialog).getByRole("button", { name: en.SR_APPLY_ADD }));
	});
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: en.SR_SAVE }));
	});
	const put = calls.find((c) => c.method === "PUT")?.body as { rules: { name: string; source: { kind: string; cidrs?: string[] }; action: { type: string } }[] };
	expect(put.rules.map((r) => [r.name, r.source.kind, r.action.type])).toEqual([
		["Block SQL injection", "any", "block"],
		["Office SQLi", "cidr", "allow"],
		[en.SR_PAIR_BLOCK_NAME("Office SQLi"), "any", "block"],
	]);
	expect(put.rules[1].source.cidrs).toEqual(["10.20.0.0/16"]);
});

// SHIELD: one rules engine — triggered rules (once response rules) in the same table and editor.
describe("triggered rules", () => {
	const TRIGGERED = {
		id: "c123",
		name: "Scanners",
		enabled: true,
		threat: { kind: "any_request" },
		source: { kind: "any" },
		target: { apps: [], paths: [], methods: [] },
		action: { type: "block" },
		enforcedAt: "auto",
		note: "",
		trigger: { kind: "threshold", measure: "path_scan", filter: [], count: 30, windowSeconds: 60, per: "client_ip", mode: "enforce", durationMinutes: 60, cooldownMinutes: 15, requireApproval: true, aiJudge: true },
		changedAt: null,
		changedByUserId: null,
	};
	const withTriggered = (over: Partial<RulesView> = {}): RulesView => ({ ...VIEW, set: { ...VIEW.set, rules: [...VIEW.set.rules, TRIGGERED as unknown as RulesView["set"]["rules"][number]] }, ...over });
	const ACTION = { id: "a1", ruleId: "c123", ruleName: "Scanners", targetKind: "client_ip", target: "198.51.100.9", trigger: "path_scan", observed: 40, threshold: 30, windowSeconds: 60, summary: {}, intended: "block", mode: "enforce", outcome: "blocked", reason: null, decidedBy: "rule", aiVerdict: null, expiresAt: "2999-01-01T00:00:00.000Z", undoneAt: null, createdAt: new Date().toISOString() };
	const serve = (view: RulesView) => {
		global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
			calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
			const data = url.endsWith("/hits")
				? { window: { start: "", end: "" }, rules: {}, raspRules: {}, unavailable: [] }
				: url.startsWith("/api/response-rules")
					? { rules: [], allowList: [], actions: [ACTION], settings: { aiAutoBlock: false, aiThreshold: 0.9, aiActions: [], updatedAt: null }, canManage: true, callerAddress: null }
					: init?.method === "PUT"
						? { version: 4, hash: "b".repeat(64) }
						: view;
			return { ok: true, status: 200, json: async () => data };
		}) as unknown as typeof fetch;
	};

	it("reads When · Trigger · Then · For · Mode, counts its hits, and the Triggered filter shows only them", async () => {
		serve(withTriggered());
		const onTrigger = jest.fn();
		const { rerender } = render(<SecurityRules initialApp={null} onTrigger={onTrigger} />);
		await screen.findAllByText("Scanners");
		expect(screen.getByText(en.SR_TRIGGER_THRESHOLD_TEXT(30, 60, en.RESPONSE_GROUP_LABELS.client_ip))).toBeTruthy();
		expect(screen.getByText(en.SR_FOR_MINUTES(60))).toBeTruthy();
		expect(screen.getByText(`${en.RESPONSE_MODE_LABELS.enforce} · ${en.SR_MODE_ASK_FIRST}`)).toBeTruthy();
		expect(screen.getAllByText(en.SR_TRIGGER_EVERY_TIME).length).toBeGreaterThan(0);
		expect(await screen.findByText(en.SR_THRESHOLD_FIRED_DAY(1))).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${en.SR_TRIGGER_FILTER_LABELS.threshold}`) }));
		expect(onTrigger).toHaveBeenCalledWith("threshold");
		await act(async () => {
			rerender(<SecurityRules initialApp={null} trigger="threshold" onTrigger={onTrigger} />);
		});
		expect(screen.queryByRole("button", { name: "Block SQL injection" })).toBeNull();
		expect(screen.getByRole("button", { name: "Scanners" })).toBeTruthy();
		// The automatic block it has in force: a countdown and Undo.
		expect(screen.getByText(en.SR_FROM_RESPONSE_RULE("Login flood"))).toBeTruthy();
	});

	it("an automatic block is undone from its row", async () => {
		serve({ ...withTriggered(), readThrough: [{ ...VIEW.readThrough[0], actionId: "a1", expiresAt: "2999-01-01T00:00:00.000Z" }] });
		render(<SecurityRules initialApp={null} />);
		await screen.findAllByText("Scanners");
		await act(async () => {
			fireEvent.click(screen.getAllByRole("button", { name: en.RESPONSE_UNDO })[0]);
		});
		expect(calls.find((c) => c.method === "POST" && c.url === "/api/response-rules/actions/a1")?.body).toEqual({ op: "undo" });
	});

	it("with Edge manage only: triggered rules are editable, every-time rules are not, and the page says why", async () => {
		serve(withTriggered({ canManage: false, canManageThreshold: true }));
		render(<SecurityRules initialApp={null} />);
		await screen.findAllByText("Scanners");
		expect(screen.getByText(en.SR_THRESHOLD_ONLY_NOTE)).toBeTruthy();
		const toggles = screen.getAllByRole("switch", { name: en.SR_COL_ENABLED }) as HTMLInputElement[];
		expect(toggles[0].disabled).toBe(true);
		expect(toggles[1].disabled).toBe(false);
		// A new rule can only be triggered: the every-time choice is off, with the reason.
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: en.SR_ADD_RULE }));
		});
		const dialog = await screen.findByRole("dialog", { name: en.SR_ADD_RULE });
		expect((within(dialog).getByRole("radio", { name: new RegExp(en.SR_TRIGGER_KIND_LABELS.every_time) }) as HTMLInputElement).disabled).toBe(true);
		expect((within(dialog).getByRole("radio", { name: new RegExp(en.SR_TRIGGER_KIND_LABELS.threshold) }) as HTMLInputElement).checked).toBe(true);
		expect(within(dialog).getByText(en.SR_EVERY_TIME_NEEDS_BOTH)).toBeTruthy();
	});

	it("the editor makes a triggered rule and the set is saved with it", async () => {
		serve(VIEW);
		render(<SecurityRules initialApp={null} trigger="threshold" />);
		await screen.findAllByText(en.SR_TRIGGER_FILTER_LABELS.threshold);
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: en.SR_ADD_RULE }));
		});
		const dialog = await screen.findByRole("dialog", { name: en.SR_ADD_RULE });
		fireEvent.change(within(dialog).getByRole("textbox", { name: new RegExp(`^${en.SR_FIELD_NAME}`) }), { target: { value: "Login flood" } });
		fireEvent.change(within(dialog).getByDisplayValue(en.RESPONSE_TRIGGER_LABELS.path_scan), { target: { value: "auth_failures" } });
		await act(async () => {
			fireEvent.click(within(dialog).getByRole("button", { name: en.SR_APPLY_ADD }));
		});
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: en.SR_SAVE }));
		});
		const put = calls.find((c) => c.method === "PUT");
		const rules = (put?.body as { rules: { name: string; trigger?: unknown; action: unknown }[] }).rules;
		expect(rules.at(-1)).toMatchObject({ name: "Login flood", action: { type: "challenge" }, trigger: { kind: "threshold", measure: "auth_failures", count: 20, per: "client_ip", mode: "monitor", durationMinutes: 60 } });
	});
});

// SHIELD: Edge firewall rules — Edge's packet firewall rules are rows of the one table, and the built-in decoy rule is a locked system row.
describe("Edge firewall rules and the decoy system rule", () => {
	const FW = {
		id: "ssh-office",
		name: "SSH from the office",
		enabled: true,
		threat: { kind: "edge_firewall", direction: "inbound", protocol: "tcp", fromPort: 22, toPort: 22, icmpType: null, priority: 20, ipSets: ["office"], countries: [], signedInGroups: null, newPerMinute: null, instances: ["inst_a"], edgeId: "sg-7" },
		source: { kind: "cidr", cidrs: ["203.0.113.0/24"] },
		target: { apps: [], paths: [], methods: [] },
		action: { type: "allow" },
		enforcedAt: "auto",
		note: "",
		changedAt: null,
		changedByUserId: null,
	};
	const FW_VIEW = {
		...VIEW,
		set: { ...VIEW.set, rules: [...VIEW.set.rules, FW as unknown as RulesView["set"]["rules"][number]] },
		compiled: [
			...VIEW.compiled,
			{
				id: "ssh-office",
				edge: { layer: "edge", status: "not_applicable", notes: [], outputs: [] },
				rasp: [],
				sdkGuard: { layer: "sdk_guard", status: "not_applicable", notes: [], outputs: [] },
				network: { layer: "network", status: "not_applicable", notes: [], outputs: [] },
				edgeFirewall: { layer: "edge_firewall", status: "enforced", notes: [{ code: "edge_firewall_enforced", detail: "edge-a" }], outputs: [{ code: "edge_firewall_rule", value: "edge-a" }] },
			},
		],
		edgeFirewall: { instances: [{ id: "inst_a", name: "edge-a" }, { id: "inst_b", name: "edge-b" }], ipSets: ["office"], hits: { "ssh-office": [{ instance: "edge-a", packets: 4 }] } },
	} as RulesView;
	const serve = (view: RulesView) => {
		global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
			calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
			const data = url.endsWith("/hits") ? { window: { start: "", end: "" }, rules: {}, raspRules: {}, unavailable: [] } : url.startsWith("/api/security/identity-providers") ? { providers: [] } : init?.method === "PUT" ? { version: 4 } : view;
			return { ok: true, status: 200, json: async () => data };
		}) as unknown as typeof fetch;
	};

	it("shows the decoy rule locked and always on, opened to the honeypot settings, and only while the filters allow it", async () => {
		serve(VIEW);
		await act(async () => {
			render(<SecurityRules initialApp={null} />);
		});
		await screen.findAllByText("Block SQL injection");
		const row = document.getElementById("rule-row-system-decoy-block") as HTMLElement;
		expect(within(row).getByText(en.SR_SYSTEM_RULE)).toBeTruthy();
		expect(within(row).getByText(en.SR_SYSTEM_ALWAYS_ON)).toBeTruthy();
		expect(within(row).getByLabelText(en.SR_SYSTEM_LOCKED)).toBeTruthy();
		// Locked: no toggle, move, edit or delete.
		expect(within(row).queryByRole("switch")).toBeNull();
		expect(within(row).queryByRole("button", { name: en.SR_EDIT_RULE })).toBeNull();
		expect(within(row).queryByRole("button", { name: en.SR_DELETE_RULE })).toBeNull();
		fireEvent.click(within(row).getByRole("button", { name: en.SR_SYSTEM_DECOY_NAME }));
		expect(screen.getByText(en.SR_SYSTEM_DECOY_SETTINGS).closest("a")?.getAttribute("href")).toBe("/security/rules?tab=settings&section=honeypots");
		fireEvent.change(screen.getByLabelText(en.SR_FILTER_LAYER), { target: { value: "rasp" } });
		expect(document.getElementById("rule-row-system-decoy-block")).toBeNull();
	});

	it("shows an Edge firewall rule like any rule: its packet match, peer, instances, Edge priority, packets, and drills to each instance", async () => {
		serve(FW_VIEW);
		await act(async () => {
			render(<SecurityRules initialApp={null} initialLayer="edge_firewall" />);
		});
		await screen.findAllByText("SSH from the office");
		// The layer filter opened on Edge firewall: only that rule (and no system row).
		expect(screen.queryByRole("button", { name: "Block SQL injection" })).toBeNull();
		expect(document.getElementById("rule-row-system-decoy-block")).toBeNull();
		const row = document.getElementById("rule-row-ssh-office") as HTMLElement;
		expect(within(row).getByText(`${en.SR_THREAT_LABELS.edge_firewall} · ${en.SR_FW_WHEN("inbound", "TCP", "22")}`)).toBeTruthy();
		expect(within(row).getByText(`203.0.113.0/24 · ${en.SR_FW_PEER_SETS("office")}`)).toBeTruthy();
		expect(within(row).getByText("edge-a")).toBeTruthy();
		expect(within(row).getByText(en.SR_FW_PRIORITY_CELL(20))).toBeTruthy();
		expect(within(row).getByText(en.SR_FW_HITS(4))).toBeTruthy();
		expect(within(row).getByText(en.SR_LAYER_LABELS.edge_firewall)).toBeTruthy();
		// Search finds it by the id Edge counts it by.
		fireEvent.change(screen.getByLabelText(en.SR_SEARCH), { target: { value: "sg-7" } });
		expect(document.getElementById("rule-row-ssh-office")).toBeTruthy();
		fireEvent.click(within(row).getByRole("button", { name: "SSH from the office" }));
		expect(screen.getByText(en.SR_FW_HITS_TITLE)).toBeTruthy();
		expect(screen.getByText(en.SR_FW_INSTANCE_REPORTS).closest("a")?.getAttribute("href")).toBe("/security/rules?tab=settings&section=edge_firewall");
	});

	it("the editor makes an Edge firewall rule and the set is saved with it", async () => {
		serve(FW_VIEW);
		await act(async () => {
			render(<SecurityRules initialApp={null} />);
		});
		await screen.findAllByText("Block SQL injection");
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: en.SR_ADD_RULE }));
		});
		const dialog = await screen.findByRole("dialog", { name: en.SR_ADD_RULE });
		fireEvent.change(within(dialog).getByRole("textbox", { name: new RegExp(`^${en.SR_FIELD_NAME}`) }), { target: { value: "No outbound SMTP" } });
		fireEvent.change(within(dialog).getByLabelText(en.SR_FIELD_THREAT), { target: { value: "edge_firewall" } });
		fireEvent.change(within(dialog).getByLabelText(en.SR_FW_DIRECTION), { target: { value: "outbound" } });
		fireEvent.change(within(dialog).getByRole("textbox", { name: new RegExp(`^${en.SR_FW_PORTS}`) }), { target: { value: "25" } });
		fireEvent.click(within(dialog).getByRole("button", { name: "edge-b" }));
		await act(async () => {
			fireEvent.click(within(dialog).getByRole("button", { name: en.SR_APPLY_ADD }));
		});
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: en.SR_SAVE }));
		});
		const body = calls.find((c) => c.method === "PUT")?.body as { rules: { name: string; threat: Record<string, unknown>; action: unknown; target: unknown; enforcedAt: string }[] };
		const added = body.rules.find((r) => r.name === "No outbound SMTP");
		expect(added).toMatchObject({ action: { type: "block" }, enforcedAt: "auto", target: { apps: [], paths: [], methods: [] }, threat: { kind: "edge_firewall", direction: "outbound", protocol: "tcp", fromPort: 25, toPort: 25, priority: 30, instances: ["inst_b"], edgeId: null } });
	});
});

// SHIELD: threat intel in Rules — a feed set to block at Edge is a read-only row of the one table, so it shows everything that blocks.
it("lists each feed Edge blocks from as a read-only row that opens the feed in the Threat intel tab", async () => {
	const view: RulesView = {
		...VIEW,
		readThrough: [
			{ key: "threat_feed:f1", source: "threat_intel", kind: "threat_feed", layer: "edge", name: "Spamhaus DROP (IPv4)", match: "", action: "block", enabled: true, feedId: "f1", entries: 1234 },
			...VIEW.readThrough,
		],
	};
	global.fetch = jest.fn(async (url: string) => ({ ok: true, status: 200, json: async () => (url.endsWith("/hits") ? { rules: {}, raspRules: {}, unavailable: [] } : view) })) as unknown as typeof fetch;
	await act(async () => {
		render(<SecurityRules initialApp={null} />);
	});
	const row = await screen.findByTestId("sr-threat-feed-row");
	expect(within(row).getByText(en.SR_THREAT_FEED_ROW("Spamhaus DROP (IPv4)"))).toBeTruthy();
	expect(within(row).getByText(en.SR_THREAT_FEED_ENTRIES(1234))).toBeTruthy();
	expect(within(row).getByText(en.SR_THREAT_FEED_READ_ONLY)).toBeTruthy();
	expect(within(row).getByText(en.SR_READ_THROUGH_LABELS.threat_intel).closest("a")?.getAttribute("href")).toBe("/security/rules?tab=threat_intel&section=feeds&feed=f1");
	// Read-only: no editing, moving or undo on the row.
	expect(within(row).queryAllByRole("button")).toHaveLength(0);
	expect(within(row).queryByRole("checkbox")).toBeNull();
});
