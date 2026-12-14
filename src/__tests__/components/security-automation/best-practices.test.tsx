/**
 * @jest-environment jsdom
 *
 * SHIELD: best-practice playbooks — the gallery on the Playbooks page. Each
 * card says what it needs and whether the environment has it; Add opens the
 * template for review in dry run with a channel chosen, and saving adds it
 * through the templates route; an added template shows its playbook's state
 * and opens it; a role that cannot change playbooks sees no Add; a second add
 * (409) returns to the list.
 */
jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: (h?: Record<string, string>) => ({ ...(h || {}) }) }));
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/security/playbooks" }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import BestPractices from "@/components/(playground)/security/automation/best-practices";
import Playbooks from "@/components/(playground)/security/automation/playbooks";
import getMessage from "@/constants/messages";
import { playbookTemplates } from "@/lib/security/playbooks/library";
import type { PlaybookList, PlaybookView } from "@/lib/security/playbooks/shared";
import { getDatabaseConfigList } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";

const m = getMessage();
const store = useRootStore as unknown as jest.Mock;
const templates = playbookTemplates((key) => m.PB_TEMPLATES[key]);
const byKey = (key: string) => templates.find((t) => t.key === key)!;
let fetchMock: jest.Mock;

const json = (body: unknown, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body } as Response);

const list = (over: Partial<PlaybookList> = {}): PlaybookList => ({
	items: [],
	templates,
	channels: [{ id: "ch_1", name: "On-call", type: "slack", enabled: true }],
	counts: { playbooks: 0, enabled: 0, awaitingApproval: 0, runs24h: 0, failed24h: 0 },
	settings: { allowAutoContain: false, fourEyes: false },
	readiness: { edge: true, sdk: false, threatIntel: false, agents: false, decoys: false, collector: false, responseTriggers: ["auth_failures"] },
	canManage: true,
	canApprove: true,
	...over,
});

const added = (key: string, over: Partial<PlaybookView> = {}): PlaybookView => ({ ...byKey(key).input, id: `pb_${key}`, templateVersion: 1, suppressedRuns: 0, lastRunAt: null, updatedAt: new Date().toISOString(), ...over });
const card = (key: string) => document.querySelector(`[data-template="${key}"]`) as HTMLElement;

beforeEach(() => {
	store.mockImplementation((selector: unknown) => {
		if (selector === getCurrentProject) return { id: "proj_a" };
		if (selector === getDatabaseConfigList) return [{ id: "db_a", isCurrent: true }];
		return undefined;
	});
	fetchMock = jest.fn();
	global.fetch = fetchMock as unknown as typeof fetch;
	(toast.error as jest.Mock).mockClear();
	(toast.success as jest.Mock).mockClear();
});

describe("BestPractices", () => {
	it("shows every template by category, with what it needs and whether this environment has it", () => {
		render(<BestPractices data={list()} onAdd={jest.fn()} onOpen={jest.fn()} />);
		expect(screen.getByText(m.PB_LIBRARY_TITLE)).toBeInTheDocument();
		for (const t of templates) expect(screen.getByText(t.input.name)).toBeInTheDocument();
		expect(screen.getByRole("region", { name: m.PB_LIBRARY_CATEGORY_LABELS.attackers })).toBeInTheDocument();
		const brute = card("block_bruteforce");
		expect(within(brute).getByText(m.PB_TEMPLATE_WHY.block_bruteforce)).toBeInTheDocument();
		expect(brute.querySelector('[data-need="edge"]')?.getAttribute("data-met")).toBe("true");
		expect(brute.querySelector('[data-need="response_rule"]')?.getAttribute("data-met")).toBe("true");
		const runtime = card("block_runtime_attacker");
		expect(runtime.querySelector('[data-need="sdk"]')?.getAttribute("data-met")).toBe("false");
		expect(within(runtime).getByText(new RegExp(m.PB_LIBRARY_NEED_LABELS.sdk))).toHaveTextContent(m.PB_LIBRARY_NEED_MISSING);
		expect(within(card("enrich_investigate_high")).getByText(m.PB_LIBRARY_NO_NEEDS)).toBeInTheDocument();
	});

	it("Add hands the template over; an added one shows its state and opens its playbook", () => {
		const onAdd = jest.fn();
		const onOpen = jest.fn();
		const pb = added("escalate_critical", { dryRun: true });
		render(<BestPractices data={list({ items: [pb] })} onAdd={onAdd} onOpen={onOpen} />);
		fireEvent.click(screen.getByRole("button", { name: `${m.PB_LIBRARY_ADD}: ${m.PB_TEMPLATES.alert_waf_spike.name}` }));
		expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ key: "alert_waf_spike" }));
		const esc = card("escalate_critical");
		expect(within(esc).getByText(m.PB_LIBRARY_ADDED)).toBeInTheDocument();
		expect(within(esc).getByText(m.PB_DRY_RUN)).toBeInTheDocument();
		expect(within(esc).queryByRole("button", { name: new RegExp(m.PB_LIBRARY_ADD) })).toBeNull();
		fireEvent.click(within(esc).getByRole("button", { name: m.PB_LIBRARY_OPEN }));
		expect(onOpen).toHaveBeenCalledWith(pb);
	});

	it("says when a newer version of an added template exists", () => {
		const t = byKey("escalate_critical");
		render(<BestPractices data={list({ items: [added("escalate_critical", { templateVersion: t.version - 1 })] })} onAdd={jest.fn()} onOpen={jest.fn()} />);
		expect(within(card("escalate_critical")).getByText(m.PB_LIBRARY_NEWER)).toBeInTheDocument();
	});

	it("a role that cannot change playbooks sees the library but no Add or Open", () => {
		render(<BestPractices data={list({ canManage: false, items: [added("escalate_critical")] })} onAdd={jest.fn()} onOpen={jest.fn()} />);
		expect(screen.getByText(m.PB_LIBRARY_READ_ONLY)).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: new RegExp(`^${m.PB_LIBRARY_ADD}`) })).toBeNull();
		expect(screen.queryByRole("button", { name: m.PB_LIBRARY_OPEN })).toBeNull();
	});
});

describe("adding from the Playbooks page", () => {
	it("reviews the template in dry run with a channel chosen, then adds it through the templates route", async () => {
		fetchMock.mockImplementation((url: string, init?: RequestInit) => {
			if (init?.method === "POST") return json({ ...added("alert_prompt_injection") }, 201);
			return json(list());
		});
		render(<Playbooks />);
		fireEvent.click(await screen.findByRole("button", { name: `${m.PB_LIBRARY_ADD}: ${m.PB_TEMPLATES.alert_prompt_injection.name}` }));
		expect(await screen.findByText(m.PB_LIBRARY_REVIEW_TITLE(m.PB_TEMPLATES.alert_prompt_injection.name))).toBeInTheDocument();
		expect(screen.getByText(m.PB_LIBRARY_REVIEW_HINT)).toBeInTheDocument();
		expect(screen.getByLabelText(m.PB_DRY_RUN_HINT)).toBeChecked();
		fireEvent.click(screen.getByRole("button", { name: m.PB_SAVE }));
		await waitFor(() => expect(toast.success).toHaveBeenCalledWith(m.PB_LIBRARY_ADDED_DONE));
		const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST")!;
		expect(post[0]).toBe("/api/security/playbooks/templates");
		const body = JSON.parse(post[1].body as string);
		expect(body.key).toBe("alert_prompt_injection");
		expect(body.playbook).toMatchObject({ dryRun: true, templateKey: "alert_prompt_injection" });
		expect(body.playbook.steps[0]).toMatchObject({ type: "notify", channelId: "ch_1" });
	});

	it("notes what is missing, and returns to the list when the template was added elsewhere", async () => {
		fetchMock.mockImplementation((url: string, init?: RequestInit) => {
			if (init?.method === "POST") return json({ err: m.PB_LIBRARY_ALREADY_ADDED, playbookId: "pb_x" }, 409);
			return json(list());
		});
		render(<Playbooks />);
		fireEvent.click(await screen.findByRole("button", { name: `${m.PB_LIBRARY_ADD}: ${m.PB_TEMPLATES.block_runtime_attacker.name}` }));
		expect(await screen.findByText(m.PB_LIBRARY_MISSING_NOTE)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: m.PB_SAVE }));
		await waitFor(() => expect(toast.error).toHaveBeenCalledWith(m.PB_LIBRARY_ALREADY_ADDED));
		expect(await screen.findByText(m.PB_LIBRARY_TITLE)).toBeInTheDocument();
	});

	it("shows the load error, and the role message when it cannot read", async () => {
		fetchMock.mockImplementation(() => json({ err: "Boom" }, 500));
		const { unmount } = render(<Playbooks />);
		expect(await screen.findByText("Boom")).toBeInTheDocument();
		unmount();
		fetchMock.mockImplementation(() => json({}, 403));
		render(<Playbooks />);
		expect(await screen.findByText(m.PB_DENIED)).toBeInTheDocument();
	});
});
