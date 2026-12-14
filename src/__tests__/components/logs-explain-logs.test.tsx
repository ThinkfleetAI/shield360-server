/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from "@testing-library/react";
import ExplainLogs from "@/components/(playground)/logs/explain-logs";
import * as en from "@/constants/messages/en";

// SHIELD: AI analyst — "Explain with AI" in the log explorer.

jest.mock("react-markdown", () => ({ __esModule: true, default: ({ children }: { children: string }) => <div>{children}</div> }));

const reply = (data: unknown) => (global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ data }) })) as unknown as typeof fetch);

it("sends the explorer's filters and shows the explanation", async () => {
	reply({ status: "ok", text: "Timeouts against the orders API", model: "claude", patterns: 2 });
	render(<ExplainLogs body='{"timeLimit":{}}' />);
	await act(async () => {
		fireEvent.click(screen.getByText(en.LOG_EXPLAIN_BUTTON));
	});
	expect((global.fetch as jest.Mock).mock.calls[0]).toEqual(["/api/telemetry/logs/explain", expect.objectContaining({ method: "POST", body: '{"timeLimit":{}}' })]);
	expect(await screen.findByText("Timeouts against the orders API")).toBeTruthy();
	expect(screen.getByText(en.LOG_EXPLAIN_MODEL("claude", 2))).toBeTruthy();
});

it("says why the analyst refused", async () => {
	reply({ status: "refused", reason: "disabled" });
	render(<ExplainLogs body="{}" />);
	await act(async () => {
		fireEvent.click(screen.getByText(en.LOG_EXPLAIN_BUTTON));
	});
	expect(await screen.findByText(en.LOG_EXPLAIN_REFUSED.disabled)).toBeTruthy();
});

it("waits for the filters before it can run", () => {
	render(<ExplainLogs body={null} />);
	expect((screen.getByText(en.LOG_EXPLAIN_BUTTON).closest("button") as HTMLButtonElement).disabled).toBe(true);
});
