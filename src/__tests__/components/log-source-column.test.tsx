/**
 * @jest-environment jsdom
 *
 * SHIELD: system logs — the logs list names where each record came from: an
 * agent's `log.source`, or Application for SDK logs, which carry none.
 */
import { render, screen } from "@testing-library/react";
import { logColumns, type LogRow } from "@/components/(playground)/observability/columns";

const row = (resourceAttributes?: Record<string, string>): LogRow => ({
	rowId: "1",
	Timestamp: "2026-10-30T12:00:00Z",
	TraceId: "",
	SpanId: "",
	SeverityText: "ERROR",
	ServiceName: "",
	Body: "boom",
	ResourceAttributes: resourceAttributes,
});

it.each([
	[{ "log.source": "system" }, "System journal"],
	[{ "log.source": "container" }, "Container"],
	[{ "log.source": "windows_event" }, "Windows Event Log"],
	[{ "service.name": "checkout" }, "Application"],
	[undefined, "Application"],
])("shows the source of %p as %p", (attrs, label) => {
	render(<>{logColumns.source!.cell({ row: row(attrs), extraFunctions: {} })}</>);
	expect(screen.getByText(label)).toBeTruthy();
});
