/** @jest-environment jsdom */
// SHIELD: unified explore — each row of "Both" says what it is: a span its
// name, duration and status; a log line its level and message.
import { fireEvent, render, screen, within } from "@testing-library/react";
import * as en from "@/constants/messages/en";

jest.mock("next/navigation", () => ({ useRouter: () => ({ replace: jest.fn() }), usePathname: () => "/explore", useSearchParams: () => new URLSearchParams() }));
jest.mock("recharts", () => ({}));

import { ExploreTable, parseSelected, isErrorSpan } from "@/components/(playground)/explore/explore-both";
import type { ExploreRow } from "@/lib/platform/explore/merge";

const rows: ExploreRow[] = [
	{ kind: "span", id: "s1", time: "2026-11-24 10:00:02.000000000", record: { SpanName: "POST /checkout", Duration: "1500000000", StatusCode: "STATUS_CODE_ERROR", ServiceName: "api" } },
	{ kind: "log", id: "l1", time: "2026-11-24 10:00:01.000000000", record: { SeverityText: "WARN", Body: "slow query\nstack", ServiceName: "db" } },
];

it("labels spans and log lines, and opens the one picked", () => {
	const onOpen = jest.fn();
	render(<ExploreTable rows={rows} selectedKey="log:l1" onOpen={onOpen} />);
	const table = screen.getByRole("table", { name: en.EXPLORE_TABLE_LABEL });
	const [, spanRow, logRow] = within(table).getAllByRole("row");
	expect(spanRow.textContent).toContain(en.EXPLORE_KIND_NAMES.span);
	expect(spanRow.textContent).toContain("POST /checkout");
	expect(spanRow.textContent).toContain(en.EXPLORE_DURATION(1500));
	expect(spanRow.textContent).toContain(en.EXPLORE_SPAN_STATUS.error);
	expect(logRow.textContent).toContain(en.EXPLORE_KIND_NAMES.log);
	expect(logRow.textContent).toContain("WARN");
	expect(logRow.textContent).toContain("slow query");
	expect(logRow.textContent).not.toContain("stack");
	expect(logRow).toHaveAttribute("aria-selected", "true");
	fireEvent.click(spanRow);
	expect(onOpen).toHaveBeenCalledWith(rows[0]);
	fireEvent.keyDown(logRow, { key: "Enter" });
	expect(onOpen).toHaveBeenCalledWith(rows[1]);
});

it("reads the open row from the URL, and nothing else", () => {
	expect(parseSelected("span:abc")).toEqual({ kind: "span", id: "abc" });
	expect(parseSelected("log:77")).toEqual({ kind: "log", id: "77" });
	for (const bad of [null, "", "abc", "metric:1", "span:"]) expect(parseSelected(bad)).toBeNull();
	expect(isErrorSpan({ StatusCode: "Error" })).toBe(true);
	expect(isErrorSpan({ StatusCode: "STATUS_CODE_OK" })).toBe(false);
});
