/** @jest-environment jsdom */
import { render, screen, waitFor } from "@testing-library/react";
import BehaviorEvents, { BEHAVIOR_EVENT_ROUTES } from "@/components/(playground)/detections/behavior-events";
import getMessage from "@/constants/messages";

// SHIELD: behavior drill-down — the events behind a runtime protection spike, in the detection panel.

jest.mock("next/link", () => ({ __esModule: true, default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: (h: Record<string, string>) => h }));
jest.mock("@/store", () => ({ useRootStore: (sel: (s: unknown) => unknown) => sel({}) }));
jest.mock("@/selectors/database-config", () => ({ getPingStatus: () => "success" }));

const m = getMessage();
const drill = { signal: "rasp_events", dimension: "ai_attack_agent", start: "2026-12-02T11:10:00.000Z", end: "2026-12-02T12:58:00.000Z" };
const id = (n: number) => `0123456789abcdef0123456789abcd${String(n).padStart(2, "0")}`;
const group = (n: number) => ({ app: "demo-saas", route: `/api/r${n}`, method: "POST", attack: "ai_attack_agent", events: 10 - n, blocked: 10 - n, monitored: 0, lastSeen: "2026-12-02 12:40:00", latestEventId: id(n), rules: [], cve: "" });
const answer = (status: number, data?: unknown) => Promise.resolve({ ok: status < 300, status, json: async () => ({ data }) } as Response);
const self = (href: string) => href;

let fetchMock: jest.Mock;
beforeEach(() => {
	fetchMock = jest.fn();
	global.fetch = fetchMock as unknown as typeof fetch;
});

it("lists the routes, each opening its events and its latest event, with a link for the rest", async () => {
	const groups = Array.from({ length: BEHAVIOR_EVENT_ROUTES + 2 }, (_, i) => group(i));
	fetchMock.mockReturnValue(answer(200, { totals: { events: 50, blocked: 50, monitored: 0, apps: 1 }, groups, truncated: false, unavailable: false }));
	render(<BehaviorEvents app="demo-saas" drill={drill} inWorkspace={self} />);
	expect(await screen.findByText(m.DETECTIONS_BEHAVIOR_EVENTS_TOTALS(50, 50, 0))).toBeInTheDocument();
	const body = JSON.parse(fetchMock.mock.calls[0][1].body);
	expect(body).toMatchObject({ app: "demo-saas", attack: "ai_attack_agent", timeLimit: { start: drill.start } });
	expect(screen.getByRole("link", { name: "POST /api/r0" }).getAttribute("href")).toContain("/security/rasp?app=demo-saas&attack=ai_attack_agent&route=%2Fapi%2Fr0&events=1");
	expect(screen.getAllByRole("link", { name: m.DETECTIONS_BEHAVIOR_OPEN_LATEST })[0].getAttribute("href")).toContain(`${id(0)}?source=rasp`);
	expect(screen.getAllByRole("link", { name: m.DETECTIONS_BEHAVIOR_OPEN_LATEST })).toHaveLength(BEHAVIOR_EVENT_ROUTES);
	expect(screen.getByRole("link", { name: m.DETECTIONS_BEHAVIOR_MORE(2) })).toBeInTheDocument();
});

it("says when there are no events, when access is denied and when the read failed", async () => {
	fetchMock.mockReturnValueOnce(answer(200, { totals: { events: 0, blocked: 0, monitored: 0, apps: 0 }, groups: [], truncated: false, unavailable: false }));
	const { unmount } = render(<BehaviorEvents app="demo-saas" drill={drill} inWorkspace={self} />);
	expect(await screen.findByText(m.DETECTIONS_BEHAVIOR_EVENTS_EMPTY)).toBeInTheDocument();
	unmount();
	fetchMock.mockReturnValueOnce(answer(403));
	const second = render(<BehaviorEvents app="demo-saas" drill={drill} inWorkspace={self} />);
	expect(await screen.findByText(m.DETECTIONS_BEHAVIOR_EVENTS_DENIED)).toBeInTheDocument();
	second.unmount();
	fetchMock.mockReturnValueOnce(answer(500));
	render(<BehaviorEvents app="demo-saas" drill={drill} inWorkspace={self} />);
	expect(await screen.findByText(m.DETECTIONS_BEHAVIOR_EVENTS_FAILED)).toBeInTheDocument();
});

it("shows nothing and reads nothing for a finding that is not a runtime protection spike", async () => {
	const { container } = render(<BehaviorEvents app="demo-saas" drill={{ ...drill, signal: "error_rate", dimension: "" }} inWorkspace={self} />);
	await waitFor(() => expect(fetchMock).not.toHaveBeenCalled());
	expect(container).toBeEmptyDOMElement();
});
