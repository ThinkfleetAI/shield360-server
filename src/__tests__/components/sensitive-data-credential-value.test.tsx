/**
 * @jest-environment jsdom
 *
 * SHIELD: credential findings — the drawer never shows nothing for a
 * credential: it says the value is not kept (with the Data retention link),
 * was not captured, needs a permission, or offers to view it from the
 * credential store with a reason.
 */
jest.mock("next/link", () => ({ __esModule: true, default: ({ href, children, ...rest }: any) => <a href={href} {...rest}>{children}</a> }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import CredentialValue from "@/components/(playground)/sensitive-data/credential-value";
import type { FindingRow } from "@/components/(playground)/sensitive-data/finding-detail";

const finding: FindingRow = {
	entity: "credential",
	severity: "critical",
	confidence: 0.6,
	excerpt: "[credential]",
	field: "gen_ai.input.messages",
	user_name: "ada",
	host_name: "mac-1",
	found_at: "2026-12-01 10:00:00",
	rule_id: "builtin.assigned_secret",
	match_hash: "0123456789abcdef0123456789abcdef",
	subject_id: "0123456789abcdef",
	connector_type: "builtin-inspection",
	source: "otel_traces",
	start: 12,
};

const SECRET = ["live", "bearer", "value"].join("-");
const fetchMock = jest.fn();

function answer(status: number, body: unknown) {
	return Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body });
}

beforeEach(() => {
	fetchMock.mockReset();
	(globalThis as any).fetch = fetchMock;
});

describe("CredentialValue", () => {
	it("renders nothing for a finding that is not a credential", () => {
		const { container } = render(<CredentialValue finding={{ ...finding, entity: "email" }} />);
		expect(container).toBeEmptyDOMElement();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("says credentials are not kept and links to Data retention", async () => {
		fetchMock.mockReturnValueOnce(answer(200, { data: { state: "not_kept" } }));
		render(<CredentialValue finding={finding} />);
		expect(await screen.findByText(/Credentials are not kept, so this value can't be shown/)).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Open Data retention" })).toHaveAttribute("href", "/settings/data-retention");
		expect(screen.queryByRole("button", { name: /View credential/ })).not.toBeInTheDocument();
	});

	it("says the value was not captured", async () => {
		fetchMock.mockReturnValueOnce(answer(200, { data: { state: "not_captured" } }));
		render(<CredentialValue finding={finding} />);
		expect(await screen.findByText(/This value was not captured/)).toBeInTheDocument();
	});

	it("says the permission is needed when the server refuses", async () => {
		fetchMock.mockReturnValueOnce(answer(403, { err: "Forbidden" }));
		render(<CredentialValue finding={finding} />);
		expect(await screen.findByText(/needs the "View captured credentials" permission/)).toBeInTheDocument();
	});

	it("asks for a reason, then shows the stored value", async () => {
		fetchMock.mockReturnValueOnce(answer(200, { data: { state: "stored", token: "[token:fp_1a2b3c4d]" } }));
		render(<CredentialValue finding={finding} />);
		expect(await screen.findByText(/in the credential store as \[token:fp_1a2b3c4d\]/)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: /View credential/ }));
		const submit = screen.getAllByRole("button", { name: /View credential/ }).at(-1)!;
		expect(submit).toBeDisabled();
		fireEvent.change(screen.getByLabelText(/reason|why/i), { target: { value: "confirming the leak" } });
		fetchMock.mockReturnValueOnce(answer(200, { data: { kind: "token", token: "[token:fp_1a2b3c4d]", value: SECRET } }));
		await act(async () => {
			fireEvent.click(submit);
		});
		await waitFor(() => expect(screen.getByTestId("revealed-finding-credential")).toHaveTextContent(SECRET));
		const [url, init] = fetchMock.mock.calls[1];
		expect(url).toBe("/api/inspection/findings/credential/reveal");
		expect(JSON.parse(init.body)).toMatchObject({ subjectId: finding.subject_id, start: 12, matchHash: finding.match_hash, reason: "confirming the leak" });
	});

	it("shows the server's refusal when a reveal fails", async () => {
		fetchMock.mockReturnValueOnce(answer(200, { data: { state: "stored", token: "[token:fp_1a2b3c4d]" } }));
		render(<CredentialValue finding={finding} />);
		fireEvent.click(await screen.findByRole("button", { name: /View credential/ }));
		fireEvent.change(screen.getByLabelText(/reason|why/i), { target: { value: "confirming the leak" } });
		fetchMock.mockReturnValueOnce(answer(429, { err: "Too many reveals." }));
		await act(async () => {
			fireEvent.click(screen.getAllByRole("button", { name: /View credential/ }).at(-1)!);
		});
		expect(await screen.findByRole("alert")).toHaveTextContent("Too many reveals.");
	});
});
