/** @jest-environment jsdom */
import { fireEvent, render, screen } from "@testing-library/react";
import FlameGraph, { flameBars, matchesFilter } from "@/components/(playground)/observability/flame-graph";
import SpanFilterBar from "@/components/(playground)/observability/span-filter-bar";
import { RequestProvider } from "@/components/(playground)/request/request-context";
import { spanCategory } from "@/lib/traces/span-category";
import type { TraceHeirarchySpan } from "@/types/trace";
import * as en from "@/constants/messages/en";

// SHIELD: trace views — the flame graph and the span-type filters.

const span = (id: string, name: string, offsetMs: number, durMs: number, attrs: Record<string, string> = {}, children: TraceHeirarchySpan[] = [], status = "Unset"): TraceHeirarchySpan => ({
	SpanId: id,
	SpanName: name,
	Timestamp: new Date(Date.UTC(2026, 10, 2, 12, 0, 0) + offsetMs).toISOString().replace("Z", ""),
	Duration: durMs * 1e6,
	StatusCode: status,
	SpanAttributes: attrs,
	children,
});

const trace = span("root", "GET /checkout", 0, 1000, { "http.route": "/checkout" }, [
	span("db", "SELECT orders", 100, 200, { "db.system": "postgresql" }),
	span("llm", "chat gpt-4o", 400, 500, { "gen_ai.system": "openai" }, [], "Error"),
]);

it("tells kinds of work apart", () => {
	expect(spanCategory({ SpanAttributes: { "gen_ai.request.model": "gpt-4o" } })).toBe("llm");
	expect(spanCategory({ SpanAttributes: { "db.system.name": "redis" } })).toBe("database");
	expect(spanCategory({ SpanAttributes: { "messaging.system": "kafka" } })).toBe("messaging");
	expect(spanCategory({ SpanAttributes: { "http.request.method": "GET" } })).toBe("http");
	expect(spanCategory({})).toBe("function");
});

it("places each span by start and duration over the trace's window", () => {
	const { bars, windowMs, depth } = flameBars(trace);
	expect(windowMs).toBe(1000);
	expect(depth).toBe(2);
	const db = bars.find((b) => b.span.SpanId === "db")!;
	expect(db).toMatchObject({ depth: 1, category: "database", error: false });
	expect(db.leftPct).toBeCloseTo(10);
	expect(db.widthPct).toBeCloseTo(20);
	expect(bars.find((b) => b.span.SpanId === "llm")!.error).toBe(true);
});

it("filters by kind and by errors", () => {
	expect(matchesFilter({ category: "database", error: false }, { category: "all", errorsOnly: false })).toBe(true);
	expect(matchesFilter({ category: "database", error: false }, { category: "llm", errorsOnly: false })).toBe(false);
	expect(matchesFilter({ category: "llm", error: false }, { category: "all", errorsOnly: true })).toBe(false);
	expect(matchesFilter({ category: "llm", error: true }, { category: "llm", errorsOnly: true })).toBe(true);
});

it("dims spans the filter leaves out and outlines failed ones", () => {
	render(
		<RequestProvider syncUrl={false}>
			<FlameGraph record={trace} filter={{ category: "database", errorsOnly: false }} />
		</RequestProvider>
	);
	const db = screen.getByRole("button", { name: /SELECT orders/ });
	const llm = screen.getByRole("button", { name: /chat gpt-4o/ });
	expect(db.className).toContain("opacity-100");
	expect(llm.className).toContain("opacity-25");
	expect(llm.className).toContain("ring-rose-500");
	fireEvent.click(db);
	expect(db.getAttribute("aria-pressed")).toBe("true");
});

it("changes the filter from the bar", () => {
	const onChange = jest.fn();
	render(<SpanFilterBar filter={{ category: "all", errorsOnly: false }} onChange={onChange} />);
	fireEvent.click(screen.getByText(en.TRACE_SPAN_CATEGORY.database));
	expect(onChange).toHaveBeenCalledWith({ category: "database", errorsOnly: false });
	fireEvent.click(screen.getByLabelText(en.TRACE_HIGHLIGHT_ERRORS));
	expect(onChange).toHaveBeenLastCalledWith({ category: "all", errorsOnly: true });
});
