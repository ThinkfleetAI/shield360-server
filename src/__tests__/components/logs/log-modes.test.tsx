/** @jest-environment jsdom */
// SHIELD: log triage — the stream's toggle holds Raw, Table, Groups, Patterns
// and Triage. Switching views keeps the filter and the range; a group or a
// triage "+ filter" adds the value as a clause and goes back to the stream;
// every view says when it is loading, failed, empty, unavailable or partial.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import LogStreamList from "@/components/(playground)/logs/log-stream-list";
import { FilterBarProvider } from "@/components/(playground)/filter-bar/filter-bar-context";
import { useRootStore } from "@/store";
import * as en from "@/constants/messages/en";
import type { FilterClause } from "@/lib/platform/filter-query/model";

jest.mock("next/link", () => ({ __esModule: true, default: ({ href, children, ...rest }: any) => <a href={href} {...rest}>{children}</a> }));

const timeLimit = { type: "CUSTOM", start: "2026-11-08T00:00:00.000Z", end: "2026-11-09T00:00:00.000Z" };
const service: FilterClause = { scope: "field", key: "service", op: "is", values: ["checkout"] };
const store = () => useRootStore.getState().filter.details as any;

type Route = (body: any) => { ok?: boolean; json: unknown } | Promise<never>;
let routes: Record<string, Route>;
const bodies: Record<string, any[]> = {};
const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
	const body = init?.body ? JSON.parse(String(init.body)) : null;
	(bodies[url] ||= []).push(body);
	const reply = await (routes[url] || (() => ({ json: {} })))(body);
	return { ok: reply.ok ?? true, json: async () => reply.json };
});

beforeEach(() => {
	for (const k of Object.keys(bodies)) delete bodies[k];
	routes = {
		"/api/telemetry/logs": () => ({ json: { records: [{ rowId: "1", Timestamp: "2026-11-08 12:00:00.000000000", SeverityText: "ERROR", ServiceName: "checkout", Body: "boom" }] } }),
		"/api/telemetry/logs/groups": () => ({
			json: { err: null, total: 1000, withValue: 1000, sampleLimit: 200000, groups: [{ value: "checkout", count: 700 }, { value: "cart", count: 300 }], partial: ["window"] },
		}),
		"/api/telemetry/triage": () => ({
			json: {
				err: null,
				totals: { target: 100, baseline: 1000 },
				sampleLimit: 50000,
				rows: [{ scope: "attribute", key: "http.route", value: "/pay", targetCount: 62, baselineCount: 40, targetShare: 0.62, baselineShare: 0.04, score: 3.6 }],
				partial: [],
			},
		}),
		"/api/telemetry/logs/patterns": () => ({ json: { patterns: [{ pattern: "payment failed for <n>", count: 12, levels: ["error"], example: "payment failed for 7", firstSeen: "", lastSeen: "", services: [] }] } }),
	};
	global.fetch = fetchMock as unknown as typeof fetch;
	fetchMock.mockClear();
	act(() => {
		useRootStore.getState().filter.updateFilter("selectedConfig", {}, { clearFilter: true });
		useRootStore.getState().filter.updateFilter("selectedConfig", { filterClauses: [service] });
	});
});

function renderList() {
	const filter = { timeLimit, selectedConfig: { filterClauses: [service] }, filterReady: true, environment: "production" };
	return render(
		<FilterBarProvider signal="logs">
			<LogStreamList listUrl="/api/telemetry/logs" filter={filter} onOpen={jest.fn()} />
		</FilterBarProvider>
	);
}

const viewButton = (label: string) => {
	const button = screen.getAllByRole("button", { name: label }).find((b) => b.hasAttribute("data-log-view"));
	if (!button) throw new Error(`no view button ${label}`);
	return button;
};
const pressed = (label: string) => viewButton(label).getAttribute("aria-pressed");

it("offers Groups, Patterns and Triage beside Raw and Table", async () => {
	await act(async () => {
		renderList();
	});
	for (const label of [en.LOG_STREAM_VIEW_RAW, en.LOG_STREAM_VIEW_TABLE, en.LOG_MODE_GROUPS, en.LOG_MODE_PATTERNS, en.LOG_MODE_TRIAGE]) expect(viewButton(label)).toBeTruthy();
	expect(pressed(en.LOG_STREAM_VIEW_RAW)).toBe("true");
	expect(screen.getByRole("feed")).toBeTruthy();
	// Nothing but the stream is read until a view is chosen.
	expect(Object.keys(bodies)).toEqual(["/api/telemetry/logs"]);
});

it("keeps the filter and the range when switching views", async () => {
	await act(async () => {
		renderList();
	});
	const before = JSON.stringify({ time: store().timeLimit, clauses: store().selectedConfig.filterClauses });
	for (const label of [en.LOG_MODE_GROUPS, en.LOG_MODE_TRIAGE, en.LOG_MODE_PATTERNS]) {
		await act(async () => {
			fireEvent.click(viewButton(label));
		});
		expect(pressed(label)).toBe("true");
		expect(screen.queryByRole("feed")).toBeNull();
	}
	for (const url of ["/api/telemetry/logs/groups", "/api/telemetry/triage", "/api/telemetry/logs/patterns"]) {
		expect(bodies[url][0]).toEqual(expect.objectContaining({ timeLimit, selectedConfig: { filterClauses: [service] }, environment: "production" }));
		expect(bodies[url][0]).not.toHaveProperty("offset");
	}
	expect(bodies["/api/telemetry/triage"][0]).toEqual(expect.objectContaining({ signal: "logs", target: { kind: "errors" } }));
	await act(async () => {
		fireEvent.click(viewButton(en.LOG_STREAM_VIEW_TABLE));
	});
	expect(screen.getByRole("feed")).toBeTruthy();
	expect(JSON.stringify({ time: store().timeLimit, clauses: store().selectedConfig.filterClauses })).toBe(before);
});

it("drills down from a group: the value becomes a clause and the stream comes back", async () => {
	await act(async () => {
		renderList();
	});
	await act(async () => {
		fireEvent.click(viewButton(en.LOG_MODE_GROUPS));
	});
	expect(await screen.findByText(en.LOG_GROUPS_TOTALS(1000, 1000))).toBeTruthy();
	expect(screen.getByText("70.0%")).toBeTruthy();
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: en.LOG_MODES_ADD_FILTER_FOR("Service", "cart") }));
	});
	expect(store().selectedConfig.filterClauses).toEqual([{ scope: "field", key: "service", op: "is", values: ["checkout", "cart"] }]);
	expect(pressed(en.LOG_STREAM_VIEW_RAW)).toBe("true");
	expect(screen.getByRole("feed")).toBeTruthy();
});

it("groups by an attribute key typed in", async () => {
	await act(async () => {
		renderList();
	});
	await act(async () => {
		fireEvent.click(viewButton(en.LOG_MODE_GROUPS));
	});
	fireEvent.change(screen.getByRole("textbox", { name: en.LOG_GROUPS_ATTRIBUTE_KEY }), { target: { value: "http.route" } });
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: en.LOG_GROUPS_APPLY }));
	});
	await waitFor(() => expect(bodies["/api/telemetry/logs/groups"].at(-1).field).toEqual({ scope: "attribute", key: "http.route" }));
});

it("shows triage rows as shares, and '+ filter' adds the value", async () => {
	await act(async () => {
		renderList();
	});
	await act(async () => {
		fireEvent.click(viewButton(en.LOG_MODE_TRIAGE));
	});
	expect(await screen.findByText("/pay: 62% of errors vs 4% of all logs")).toBeTruthy();
	expect(screen.getByText(en.LOG_TRIAGE_METHOD)).toBeTruthy();
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: en.LOG_MODES_ADD_FILTER_FOR("http.route", "/pay") }));
	});
	expect(store().selectedConfig.filterClauses).toEqual([service, { scope: "attribute", key: "http.route", op: "is", values: ["/pay"] }]);
	expect(pressed(en.LOG_STREAM_VIEW_RAW)).toBe("true");
});

it("reuses the patterns view; 'show these lines' searches and goes back to the stream", async () => {
	await act(async () => {
		renderList();
	});
	await act(async () => {
		fireEvent.click(viewButton(en.LOG_MODE_PATTERNS));
	});
	await screen.findByText(en.LOG_EXPLORER_PATTERN_EXAMPLE);
	await act(async () => {
		fireEvent.click(screen.getAllByRole("button", { name: en.LOG_EXPLORER_PATTERN_SHOW })[0]);
	});
	expect(store().selectedConfig.search).toBe("payment failed for");
	expect(pressed(en.LOG_STREAM_VIEW_RAW)).toBe("true");
});

describe("states", () => {
	it("says it is loading, then partial", async () => {
		let release: (v: unknown) => void = () => undefined;
		const groups = routes["/api/telemetry/logs/groups"];
		routes["/api/telemetry/logs/groups"] = (b) => new Promise((resolve) => (release = () => resolve(groups(b) as never))) as never;
		await act(async () => {
			renderList();
		});
		await act(async () => {
			fireEvent.click(viewButton(en.LOG_MODE_GROUPS));
		});
		expect(screen.getByText(en.LOG_MODES_LOADING)).toBeTruthy();
		await act(async () => release(null));
		expect(await screen.findByText(en.LOG_MODES_PARTIAL_WINDOW, { exact: false })).toBeTruthy();
	});

	it("says it failed, and retries", async () => {
		routes["/api/telemetry/triage"] = () => ({ ok: false, json: { err: "Too slow" } });
		await act(async () => {
			renderList();
		});
		await act(async () => {
			fireEvent.click(viewButton(en.LOG_MODE_TRIAGE));
		});
		expect((await screen.findByRole("alert")).textContent).toContain("Too slow");
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: en.LOG_STREAM_RETRY }));
		});
		expect(bodies["/api/telemetry/triage"]).toHaveLength(2);
	});

	it("says when there are no errors, when nothing stands out, and when the source cannot answer", async () => {
		routes["/api/telemetry/triage"] = () => ({ json: { totals: { target: 0, baseline: 10 }, rows: [] } });
		const { unmount } = await act(async () => renderList());
		await act(async () => {
			fireEvent.click(viewButton(en.LOG_MODE_TRIAGE));
		});
		expect(await screen.findByText(en.LOG_TRIAGE_NO_TARGET_LOGS)).toBeTruthy();
		unmount();

		routes["/api/telemetry/triage"] = () => ({ json: { totals: { target: 5, baseline: 10 }, rows: [] } });
		const second = await act(async () => renderList());
		await act(async () => {
			fireEvent.click(viewButton(en.LOG_MODE_TRIAGE));
		});
		expect(await screen.findByText(en.LOG_TRIAGE_NOTHING_STANDS_OUT)).toBeTruthy();
		second.unmount();

		routes["/api/telemetry/logs/groups"] = () => ({ json: { unsupported: true } });
		await act(async () => {
			renderList();
		});
		await act(async () => {
			fireEvent.click(viewButton(en.LOG_MODE_GROUPS));
		});
		expect(await screen.findByText(en.LOG_MODES_UNSUPPORTED)).toBeTruthy();
	});

	it("says when no line has the field", async () => {
		routes["/api/telemetry/logs/groups"] = () => ({ json: { total: 10, withValue: 0, groups: [] } });
		await act(async () => {
			renderList();
		});
		await act(async () => {
			fireEvent.click(viewButton(en.LOG_MODE_GROUPS));
		});
		expect(await screen.findByText(en.LOG_GROUPS_NO_VALUES("Service"))).toBeTruthy();
	});
});
