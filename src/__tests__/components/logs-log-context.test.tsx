/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from "@testing-library/react";
import LogContext, { logContextUrl } from "@/components/(playground)/logs/log-context";
import * as en from "@/constants/messages/en";

// SHIELD: log explorer — surrounding lines in a log's detail.

jest.mock("next/link", () => ({ __esModule: true, default: ({ href, children, ...rest }: any) => <a href={href} {...rest}>{children}</a> }));

const record = { Timestamp: "2026-11-02 12:00:05.000000000", ServiceName: "orders", ResourceAttributes: { "k8s.pod.name": "p1" } };
const line = (rowId: string, Body: string, SeverityText = "INFO") => ({ rowId, Timestamp: `2026-11-02 12:00:0${rowId}.000000000`, SeverityText, SeverityNumber: 0, Body, TraceId: "", SpanId: "" });

it("builds the context URL with the place when one is chosen", () => {
	expect(logContextUrl("5", record, null, 20)).toBe("/api/telemetry/logs/5/context?ts=2026-11-02+12%3A00%3A05.000000000&svc=orders&n=20");
	expect(logContextUrl("5", record, { key: "k8s.pod.name", value: "p1" }, 20)).toContain("hk=k8s.pod.name&hv=p1");
});

it("marks this line, links the others, and narrows to the pod", async () => {
	global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ err: null, lines: [line("4", "before", "ERROR"), line("5", "this one"), line("6", "after")] }) })) as unknown as typeof fetch;
	await act(async () => {
		render(<LogContext rowId="5" record={record} from="/telemetry?tab=logs" />);
	});
	expect(screen.getByText("this one").closest("article")?.getAttribute("aria-current")).toBe("true");
	expect(screen.getByText("before").closest("a")?.getAttribute("href")).toContain("/telemetry/logs/4?");
	expect(screen.getByText("ERROR").className).toContain("rose");
	await act(async () => {
		fireEvent.click(screen.getByText(en.LOG_CONTEXT_SCOPE_PLACE["k8s.pod.name"]));
	});
	expect((global.fetch as jest.Mock).mock.calls.at(-1)[0]).toContain("hk=k8s.pod.name");
});

it("says when there are no other lines, and when the source has none", async () => {
	global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ err: null, lines: [line("5", "alone")] }) })) as unknown as typeof fetch;
	const { unmount } = await act(async () => render(<LogContext rowId="5" record={record} />));
	expect(screen.getByText(en.LOG_CONTEXT_EMPTY)).toBeTruthy();
	unmount();
	global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ err: null, unsupported: true, lines: [] }) })) as unknown as typeof fetch;
	await act(async () => {
		render(<LogContext rowId="5" record={record} />);
	});
	expect(screen.getByText(en.LOG_CONTEXT_UNSUPPORTED)).toBeTruthy();
});
