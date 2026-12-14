/**
 * @jest-environment jsdom
 *
 * SHIELD: Security → Respond screens. Playbooks: an empty environment offers
 * the templates; the editor refuses to save a destructive step without an
 * approval step before it, and sends a valid playbook; a waiting run can be
 * approved by an approver only. Threat intel: feeds, never a credential.
 * Risk: the riskiest entities with their factors. Each follows the current
 * project: a read is only made once a project is selected.
 */
jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: (h?: Record<string, string>) => ({ ...(h || {}) }) }));
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/security/playbooks" }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import Playbooks, { RunDetail } from "@/components/(playground)/security/automation/playbooks";
import PlaybookEditor from "@/components/(playground)/security/automation/playbook-editor";
import Risk from "@/components/(playground)/security/automation/risk";
import ThreatIntel from "@/components/(playground)/security/automation/threat-intel";
import getMessage from "@/constants/messages";
import { getDatabaseConfigList } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";
import type { PlaybookList, RunView } from "@/lib/security/playbooks/shared";

const m = getMessage();
const store = useRootStore as unknown as jest.Mock;
let fetchMock: jest.Mock;

function json(body: unknown, status = 200) {
	return Promise.resolve({ ok: status < 400, status, json: async () => body } as Response);
}

const emptyList = (over: Partial<PlaybookList> = {}): PlaybookList => ({
	items: [],
	templates: [
		{
			key: "block_bruteforce",
			version: 1,
			category: "attackers",
			needs: ["edge", "response_rule"],
			input: {
				name: m.PB_TEMPLATES.block_bruteforce.name,
				description: m.PB_TEMPLATES.block_bruteforce.description,
				enabled: true,
				dryRun: true,
				templateKey: "block_bruteforce",
				trigger: { type: "response_rule", minSeverity: "info", kinds: [], responseTriggers: ["auth_failures"], minConfidence: 0, entityTypes: [], threshold: 70 },
				steps: [
					{ id: "s1", type: "approval", note: "" },
					{ id: "s2", type: "contain_block", ttlMinutes: 60 },
				],
				maxRunsPerHour: 20,
				containmentsPerHour: 5,
			},
		},
	],
	channels: [{ id: "ch_1", name: "On-call", type: "slack", enabled: true }],
	counts: { playbooks: 0, enabled: 0, awaitingApproval: 0, runs24h: 0, failed24h: 0 },
	settings: { allowAutoContain: false, fourEyes: false },
	readiness: { edge: false, sdk: false, threatIntel: false, agents: false, decoys: false, collector: false, responseTriggers: [] },
	canManage: true,
	canApprove: true,
	...over,
});

beforeEach(() => {
	store.mockImplementation((selector: unknown) => {
		if (selector === getCurrentProject) return { id: "proj_a" };
		if (selector === getDatabaseConfigList) return [{ id: "db_a", isCurrent: true }];
		return undefined;
	});
	fetchMock = jest.fn();
	global.fetch = fetchMock as unknown as typeof fetch;
});

describe("Playbooks", () => {
	it("offers the templates when there are none, and opens one in the editor", async () => {
		fetchMock.mockImplementation(() => json(emptyList()));
		render(<Playbooks />);
		expect(await screen.findByText(m.PB_EMPTY)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: `${m.PB_LIBRARY_ADD}: ${m.PB_TEMPLATES.block_bruteforce.name}` }));
		expect(await screen.findByText(m.PB_LIBRARY_REVIEW_TITLE(m.PB_TEMPLATES.block_bruteforce.name))).toBeInTheDocument();
		expect(screen.getByDisplayValue(m.PB_TEMPLATES.block_bruteforce.name)).toBeInTheDocument();
	});

	it("says so when the role cannot read it", async () => {
		fetchMock.mockImplementation(() => json({ err: "Forbidden" }, 403));
		render(<Playbooks />);
		expect(await screen.findByText("Forbidden")).toBeInTheDocument();
	});

	it("reads nothing until a project is selected", () => {
		store.mockImplementation(() => undefined);
		render(<Playbooks />);
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe("PlaybookEditor", () => {
	const props = { channels: [{ id: "ch_1", name: "On-call", type: "slack", enabled: true }], allowAutoContain: false, fourEyes: false, canApprove: true, saving: false, serverError: null, onCancel: jest.fn() };

	it("will not save a destructive step without an approval before it", () => {
		const onSave = jest.fn();
		render(
			<PlaybookEditor
				{...props}
				onSave={onSave}
				initial={{ name: "x", description: "", enabled: true, dryRun: true, templateKey: null, trigger: { type: "detection", minSeverity: "critical", kinds: [], responseTriggers: [], minConfidence: 0, entityTypes: [], threshold: 70 }, steps: [{ id: "s1", type: "contain_block", ttlMinutes: 60 }], maxRunsPerHour: 10, containmentsPerHour: 3 }}
			/>
		);
		expect(screen.getByText(m.PB_INVALID_STEP(1, m.PB_FIELD_LABELS.approval_required))).toBeInTheDocument();
		expect(screen.getByRole("button", { name: m.PB_SAVE })).toBeDisabled();
		// Automatic is not offered: the organisation does not allow it.
		expect(screen.getByLabelText(m.PB_AUTO_STEP)).toBeDisabled();
	});

	it("builds steps and sends a valid playbook", () => {
		const onSave = jest.fn();
		render(
			<PlaybookEditor
				{...props}
				onSave={onSave}
				initial={{ name: "Escalate", description: "", enabled: true, dryRun: true, templateKey: null, trigger: { type: "detection", minSeverity: "critical", kinds: [], responseTriggers: [], minConfidence: 0, entityTypes: [], threshold: 70 }, steps: [{ id: "s1", type: "enrich_intel" }], maxRunsPerHour: 10, containmentsPerHour: 3 }}
			/>
		);
		fireEvent.change(screen.getByLabelText(m.PB_ADD_STEP), { target: { value: "notify" } });
		fireEvent.click(screen.getByRole("button", { name: m.PB_ADD }));
		fireEvent.change(screen.getByLabelText(m.PB_CHANNEL), { target: { value: "ch_1" } });
		fireEvent.click(screen.getAllByRole("button", { name: m.PB_ADD_CONDITION })[1]);
		fireEvent.click(screen.getByRole("button", { name: m.PB_SAVE }));
		expect(onSave).toHaveBeenCalledTimes(1);
		const saved = onSave.mock.calls[0][0];
		expect(saved.steps.map((s: { type: string }) => s.type)).toEqual(["enrich_intel", "notify"]);
		expect(saved.steps[1]).toMatchObject({ channelId: "ch_1", condition: { field: "severity", op: "gte", value: "critical" } });
	});
});

describe("RunDetail", () => {
	const run: RunView = {
		id: "run_1",
		playbookId: "pb_1",
		playbookName: "Contain",
		triggerType: "response_rule",
		subject: { type: "response_action", id: "ra", kind: "response_rule.auth_failures", title: "Auth failures", severity: "critical", link: "/x", target: "203.0.113.0/24" },
		status: "waiting_approval",
		dryRun: false,
		steps: [
			{ id: "s1", type: "enrich_intel", status: "done", detail: m.PB_DETAIL_INTEL_MISS, durationMs: 12 },
			{ id: "s2", type: "approval", status: "waiting_approval", note: "Block it?" },
			{ id: "s3", type: "contain_block", status: "pending" },
		],
		stepIndex: 1,
		context: {},
		approvalRequestedAt: new Date().toISOString(),
		createdAt: new Date().toISOString(),
		finishedAt: null,
	};

	it("lets an approver approve, and sends the decision", async () => {
		fetchMock.mockImplementation(() => json({ ...run, status: "succeeded" }));
		const onDecided = jest.fn();
		render(<RunDetail run={run} canApprove onDecided={onDecided} />);
		expect(screen.getByText("Block it?")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: m.PB_APPROVE }));
		await waitFor(() => expect(onDecided).toHaveBeenCalled());
		expect(fetchMock.mock.calls[0][0]).toBe("/api/security/playbooks/runs/run_1");
		expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ decision: "approve", comment: "" });
	});

	it("tells everyone else it waits for an approver", () => {
		render(<RunDetail run={run} canApprove={false} onDecided={jest.fn()} />);
		expect(screen.queryByRole("button", { name: m.PB_APPROVE })).toBeNull();
		expect(screen.getByText(m.PB_APPROVAL_NEEDS_APPROVER)).toBeInTheDocument();
	});
});

describe("ThreatIntel", () => {
	it("lists feeds with their license, never a credential", async () => {
		fetchMock.mockImplementation((url: string) =>
			url.includes("/matches") ? json({ counts: { day: 0, week: 0, month: 0 }, items: [], indicatorsChecked: 42, feedsOn: 1, generatedAt: new Date().toISOString() }) : url.includes("/indicators") ? json({ items: [] }) :
			json({
				feeds: [{ id: "f1", name: "Feodo", kind: "builtin", url: "https://feodotracker.abuse.ch/x", collection: "feodo_recommended", hasCredential: true, enabled: true, enforceAtEdge: false, defaultConfidence: 85, ttlDays: 30, refreshMinutes: 360, lastFetchedAt: null, lastStatus: "never", lastError: null, indicatorCount: 42, license: "CC0" }],
				builtins: [],
				counts: { indicators: 42, manual: 0, expiringSoon: 0, matches24h: 0, edgeEntries: 0 },
				matches: [],
				canManage: false,
			})
		);
		render(<ThreatIntel />);
		expect(await screen.findByText("Feodo")).toBeInTheDocument();
		expect(screen.getByText(m.TI_LICENSE("CC0"))).toBeInTheDocument();
		expect(screen.getByText(m.TI_HAS_CREDENTIAL)).toBeInTheDocument();
		// SHIELD: threat intel outcome-first — an action the reader cannot take is disabled, with why.
		expect(screen.getByRole("button", { name: m.TI_ADD_FEED })).toBeDisabled();
	});
});

describe("Risk", () => {
	it("shows the riskiest entities and why", async () => {
		fetchMock.mockImplementation(() =>
			json({
				entities: [{ entityType: "client_network", entityKey: "203.0.113.0/24", label: "203.0.113.0/24", score: 78, factors: [{ category: "ioc_match", points: 50, signals: 2, latestAt: new Date().toISOString() }], computedAt: new Date().toISOString() }],
				counts: { high: 1, medium: 0, total: 1 },
				computedAt: new Date().toISOString(),
			})
		);
		render(<Risk />);
		expect(await screen.findByText("203.0.113.0/24")).toBeInTheDocument();
		expect(screen.getByText("78")).toBeInTheDocument();
		expect(screen.getByText(new RegExp(m.ENTITY_RISK_CATEGORY_LABELS.ioc_match))).toBeInTheDocument();
	});

	it("says when nothing has a score", async () => {
		fetchMock.mockImplementation(() => json({ entities: [], counts: { high: 0, medium: 0, total: 0 }, computedAt: null }));
		render(<Risk />);
		expect(await screen.findByText(m.RISK_EMPTY)).toBeInTheDocument();
	});
});
