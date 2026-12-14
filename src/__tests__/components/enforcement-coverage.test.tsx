/**
 * @jest-environment jsdom
 *
 * SHIELD: enforcement coverage on screen — loading, error with retry, the
 * empty environment, and the gaps-only default that leaves covered people
 * one click away.
 */

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }), usePathname: () => "/visibility/coverage", useSearchParams: () => new URLSearchParams() }));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import EnforcementCoverage from "@/components/(playground)/coverage/enforcement-coverage";
import * as m from "@/constants/messages/en";
import { buildCoverage } from "@/lib/platform/collector/coverage";
import { useRootStore } from "@/store";

const NOW = Date.now();
const device = (over: Record<string, unknown>) => ({
	id: String(over.id),
	kind: "machine" as const,
	hostname: "HOST",
	username: "jo",
	osType: "darwin",
	collectorVersion: "1.0.0",
	enrolledAt: new Date(NOW - 86_400_000 * 30),
	lastSeenAt: new Date(NOW - 60_000),
	codingAgents: [],
	codingHooks: [],
	codingHooksReportedAt: null,
	...over,
});

let reply: () => { ok: boolean; status: number; body: unknown };

beforeEach(() => {
	(useRootStore as unknown as jest.Mock).mockImplementation(() => "success");
	global.fetch = jest.fn(async () => {
		const r = reply();
		return { ok: r.ok, status: r.status, json: async () => r.body } as Response;
	}) as unknown as typeof fetch;
});

it("shows an error with a retry", async () => {
	reply = () => ({ ok: false, status: 500, body: { err: "x" } });
	render(<EnforcementCoverage />);
	expect(screen.getByText(m.COVERAGE_LOADING)).toBeInTheDocument();
	expect(await screen.findByText(m.COVERAGE_ERROR)).toBeInTheDocument();
	reply = () => ({ ok: true, status: 200, body: { data: buildCoverage([], NOW) } });
	fireEvent.click(screen.getByRole("button", { name: m.COVERAGE_RETRY }));
	expect(await screen.findByText(m.COVERAGE_EMPTY)).toBeInTheDocument();
	expect(screen.getByRole("link", { name: m.COVERAGE_EMPTY_ACTION })).toHaveAttribute("href", "/settings/collection");
});

it("shows gaps first and everyone on request", async () => {
	const report = buildCoverage(
		[
			device({ id: "a", username: "jo", hostname: "JO" }),
			device({ id: "b", kind: "browser", hostname: "browser:a", username: "jo@acme.example" }),
			device({ id: "c", username: "ana", hostname: "ANA" }),
		],
		NOW
	);
	reply = () => ({ ok: true, status: 200, body: { data: report } });
	render(<EnforcementCoverage />);
	expect(await screen.findByText(m.COVERAGE_SUMMARY_PEOPLE(1, 2))).toBeInTheDocument();
	// Ana has no browser extension; Jo is covered and hidden by default.
	expect(screen.getByText(m.COVERAGE_GAP_LABELS.no_browser)).toBeInTheDocument();
	expect(screen.queryByText("jo@acme.example")).not.toBeInTheDocument();
	fireEvent.click(screen.getByRole("button", { name: m.COVERAGE_EVERYONE }));
	await waitFor(() => expect(screen.getAllByText("jo@acme.example").length).toBeGreaterThan(0));
});
