/**
 * @jest-environment jsdom
 *
 * SHIELD: RASP attacks — the screen: what was let through first, "Block this"
 * opens an unsaved block rule, attacks that are only ever reported say so, and
 * an empty or failed read says why and what to do.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import getMessage from "@/constants/messages";
import type { RaspAttacks } from "@/lib/security/rasp/attacks-shared";

const replace = jest.fn();
let search = "";
jest.mock("next/navigation", () => ({
	useRouter: () => ({ replace }),
	usePathname: () => "/security/rasp",
	useSearchParams: () => new URLSearchParams(search),
}));
jest.mock("@/store", () => ({ useRootStore: (selector: unknown) => (selector === "ping" ? "success" : { id: "p1" }) }));
jest.mock("@/selectors/database-config", () => ({ getPingStatus: "ping" }));
jest.mock("@/selectors/project", () => ({ getCurrentProject: "project" }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));

import RaspAttacksView from "@/components/(playground)/security/rasp/rasp-attacks";

const m = getMessage();
const ID = "b".repeat(32);
const data = (over: Partial<RaspAttacks> = {}): RaspAttacks => ({
	totals: { events: 12, blocked: 4, monitored: 8, apps: 2 },
	groups: [
		{ app: "shop", route: "/cart", method: "POST", attack: "sql_injection", events: 6, blocked: 0, monitored: 6, lastSeen: "2026-11-15 10:00:00", latestEventId: ID, rules: [], cve: "" },
		{ app: "shop", route: "/search", method: "GET", attack: "xss", events: 2, blocked: 0, monitored: 2, lastSeen: "2026-11-15 09:00:00", latestEventId: ID, rules: [], cve: "" },
		{ app: "orders", route: "", method: "", attack: "ssrf", events: 4, blocked: 4, monitored: 0, lastSeen: "2026-11-14 09:00:00", latestEventId: "", rules: [], cve: "" },
	],
	truncated: false,
	unavailable: false,
	...over,
});

const respond = (body: unknown, ok = true) => {
	global.fetch = jest.fn(async () => ({ ok, status: ok ? 200 : 500, json: async () => body })) as unknown as typeof fetch;
};

beforeEach(() => {
	replace.mockReset();
	search = "";
});

describe("the attacks list", () => {
	it("shows the totals, says what was let through, and offers Block this where it can block", async () => {
		respond({ data: data() });
		render(<RaspAttacksView />);
		await screen.findByText("POST /cart");
		expect(screen.getByText(m.RASP_ATTACKS_TILE_LET_THROUGH).nextSibling).toHaveTextContent("8");
		expect(screen.getByRole("note")).toHaveTextContent(m.RASP_ATTACKS_LET_THROUGH_NOTICE("8"));

		const rows = screen.getAllByRole("row").slice(1);
		const block = within(rows[0]).getByRole("link", { name: m.RASP_ATTACKS_BLOCK });
		expect(block).toHaveAttribute("href", "/security/rules?app=shop&draftExpr=request.route+%3D%3D+%22%2Fcart%22+%26%26+attack.type+%3D%3D+%22sql_injection%22&draftAction=block");
		expect(within(rows[0]).getByRole("link", { name: m.RASP_ATTACKS_DETAILS })).toHaveAttribute("href", expect.stringContaining(ID));

		// XSS is only ever reported: no block offered.
		expect(within(rows[1]).queryByRole("link", { name: m.RASP_ATTACKS_BLOCK })).not.toBeInTheDocument();
		expect(within(rows[1]).getByText(m.RASP_ATTACKS_REPORT_ONLY)).toBeInTheDocument();

		// Already blocked: nothing to block, and no route reported says so.
		expect(within(rows[2]).getByText(m.RASP_ATTACKS_STATUS_BLOCKED)).toBeInTheDocument();
		expect(within(rows[2]).queryByRole("link", { name: m.RASP_ATTACKS_BLOCK })).not.toBeInTheDocument();
		expect(within(rows[2]).getByText(m.RASP_ATTACKS_NO_ROUTE)).toBeInTheDocument();
	});

	it("sends the filters with the request and keeps them in the address", async () => {
		search = "decision=monitored&attack=sql_injection&app=shop&window=24h";
		respond({ data: data() });
		render(<RaspAttacksView />);
		await screen.findByText("POST /cart");
		const body = JSON.parse(((global.fetch as jest.Mock).mock.calls[0][1] as RequestInit).body as string);
		expect(body).toMatchObject({ decision: "monitored", attack: "sql_injection", app: "shop" });
		expect(new Date(body.timeLimit.end).getTime() - new Date(body.timeLimit.start).getTime()).toBe(86_400_000);

		fireEvent.click(screen.getByRole("button", { name: m.RASP_ATTACKS_DECISION_LABELS.blocked }));
		expect(replace).toHaveBeenCalledWith(expect.stringContaining("decision=blocked"), { scroll: false });
	});

	it("says how to start when nothing was caught", async () => {
		respond({ data: data({ groups: [], totals: { events: 0, blocked: 0, monitored: 0, apps: 0 } }) });
		render(<RaspAttacksView />);
		expect(await screen.findByText(m.RASP_ATTACKS_EMPTY)).toBeInTheDocument();
		expect(screen.getByRole("link", { name: m.RASP_ATTACKS_SETUP_LINK })).toHaveAttribute("href", "/security/rules?tab=settings&section=rasp");
	});

	it("offers a retry when the attacks cannot be read", async () => {
		respond({}, false);
		render(<RaspAttacksView />);
		expect(await screen.findByText(m.RASP_ATTACKS_FAILED)).toBeInTheDocument();
		respond({ data: data() });
		fireEvent.click(screen.getByRole("button", { name: m.RASP_ATTACKS_RETRY }));
		await waitFor(() => expect(screen.getByText("POST /cart")).toBeInTheDocument());
	});
});
