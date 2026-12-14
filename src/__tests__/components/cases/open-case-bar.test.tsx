/** @jest-environment jsdom */
/**
 * SHIELD: bulk triage from the violations feed — a row becomes evidence by
 * its kind and id only (the server reads the event back); and the bar shows
 * only when rows are picked.
 */
import { render, screen } from "@testing-library/react";
import OpenCaseBar, { feedRowEvidence } from "@/components/(playground)/cases/open-case-bar";
import type { FeedRow } from "@/lib/platform/compliance/violations-feed";

jest.mock("next/link", () => ({ __esModule: true, default: ({ children }: { children: React.ReactNode }) => children }));
jest.mock("@/components/(playground)/demo/demo-read-only", () => ({ __esModule: true, default: ({ children }: { children: React.ReactNode }) => children }));

const row = {
	id: "guard:evt1",
	eventId: "evt1",
	occurredAt: "2026-10-14T10:00:00Z",
	category: "sensitive_data",
	outcome: "sent_anyway",
	channel: "browser_extension",
	severity: "critical",
	tool: "chatgpt",
	person: "ana",
	host: "laptop-1",
	agent: "",
	kinds: ["api_key"],
	policyId: "",
	policyName: "",
	policyVersion: "",
	summary: "sk-…Xy4z",
	reason: "Needed it for a demo",
	detailRef: { kind: "guard_event", id: "evt1" },
} as FeedRow;

describe("open case bar", () => {
	it("sends the kind and id only: no facts, person, snippet or reason", () => {
		expect(feedRowEvidence(row)).toEqual({ kind: "data_protection", ref: "guard:evt1" });
		expect(feedRowEvidence({ ...row, category: "sequence", detailRef: { kind: "sequence_violation", id: "x" }, person: "" }).kind).toBe("violation");
	});

	it("shows only when rows are picked", () => {
		const { container, rerender } = render(<OpenCaseBar rows={[]} onClear={() => undefined} />);
		expect(container).toBeEmptyDOMElement();
		rerender(<OpenCaseBar rows={[row]} onClear={() => undefined} />);
		expect(screen.getByTestId("open-case-bar")).toBeInTheDocument();
	});
});
