/**
 * @jest-environment jsdom
 *
 * SHIELD: interaction records — the table shows the record, never text, and
 * offers "View text" only where text is stored; opening it calls the audited
 * reveal route.
 */

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("@/components/(playground)/collector/entity-link", () => ({
	__esModule: true,
	default: ({ name }: { name: string }) => <span>{name}</span>,
}));
jest.mock("recharts", () => {
	const Box = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
	return { ResponsiveContainer: Box, BarChart: Box, Bar: Box, CartesianGrid: Box, Legend: Box, Tooltip: Box, XAxis: Box, YAxis: Box };
});

import { fireEvent, render, screen } from "@testing-library/react";
import { InteractionsTable } from "@/components/(playground)/compliance/ai-interactions";
import getMessage from "@/constants/messages";
import type { InteractionRow } from "@/lib/platform/compliance/ai-interactions";

const m = getMessage();

const row = (over: Partial<InteractionRow> = {}): InteractionRow => ({
	eventId: "e1-aaaaaaaa",
	occurredAt: "2026-10-02 10:00:00.000",
	userName: "ana@acme.com",
	hostName: "browser:1",
	environment: "",
	source: "extension",
	client: "gemini-web",
	site: "gemini.google.com",
	accountType: "personal",
	model: "2.5 Pro",
	promptLength: 1200,
	attachmentCount: 2,
	attachmentTypes: ["pdf", "png"],
	kinds: ["email"],
	decision: "blocked",
	sent: false,
	policyVersion: "v1",
	hasPrompt: false,
	hasResponse: false,
	responseLength: 0,
	contentTruncated: false,
	...over,
});

describe("InteractionsTable", () => {
	it("shows the record and says when text is not stored", () => {
		render(<InteractionsTable rows={[row()]} onPick={jest.fn()} onOpen={jest.fn()} />);
		expect(screen.getByText("ana@acme.com")).toBeInTheDocument();
		expect(screen.getByText("Gemini")).toBeInTheDocument();
		expect(screen.getByText(m.AI_INTERACTIONS_DECISION_LABELS.blocked)).toBeInTheDocument();
		expect(screen.getByText(m.AI_INTERACTIONS_NOT_SENT_BADGE)).toBeInTheDocument();
		expect(screen.getByText(m.AI_INTERACTIONS_FILES(2, "pdf, png"))).toBeInTheDocument();
		expect(screen.getByText(m.AI_INTERACTIONS_NO_CONTENT)).toBeInTheDocument();
		expect(screen.queryByText(m.AI_INTERACTIONS_VIEW_CONTENT)).not.toBeInTheDocument();
	});

	it("opens stored text by the record's id, and filters by a kind", () => {
		const onOpen = jest.fn();
		const onPick = jest.fn();
		render(<InteractionsTable rows={[row({ hasPrompt: true })]} onPick={onPick} onOpen={onOpen} />);
		fireEvent.click(screen.getByText(m.AI_INTERACTIONS_VIEW_CONTENT));
		expect(onOpen).toHaveBeenCalledWith("e1-aaaaaaaa");
		fireEvent.click(screen.getByText("email"));
		expect(onPick).toHaveBeenCalledWith("kind", "email");
	});

	it("has an empty state", () => {
		render(<InteractionsTable rows={[]} onPick={jest.fn()} onOpen={jest.fn()} />);
		expect(screen.getByText(m.AI_INTERACTIONS_NONE_FOUND)).toBeInTheDocument();
	});
});
