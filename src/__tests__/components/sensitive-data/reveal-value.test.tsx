/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from "@testing-library/react";
import RevealValue, { REVEAL_SECONDS } from "@/components/(playground)/sensitive-data/reveal-value";
import * as en from "@/constants/messages/en";

// SHIELD: sensitive-value reveal — a reason first, the value for a while, then hidden.

jest.mock("@/components/rbac/feature-access", () => ({ __esModule: true, default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

const finding = (entity: string) =>
	({ entity, severity: "medium", confidence: 1, excerpt: "a•••@b.com", field: "gen_ai.prompt", user_name: "", host_name: "", found_at: "", rule_id: "r", match_hash: "a".repeat(32), subject_id: "0123456789abcdef", connector_type: "c", source: "s", start: 4 }) as const;

afterEach(() => jest.useRealTimers());

it("offers nothing for kinds that are never revealed", () => {
	const { container } = render(<RevealValue finding={finding("api_key")} />);
	expect(container.textContent).toBe("");
});

it("asks for a reason, shows the value, and hides it again", async () => {
	jest.useFakeTimers();
	const fetchMock = jest.fn(async () => ({ ok: true, json: async () => ({ data: { kind: "email", value: "ada@example.com" } }) }));
	(global as unknown as { fetch: unknown }).fetch = fetchMock;
	render(<RevealValue finding={finding("email")} />);
	fireEvent.click(screen.getByText(en.SENSITIVE_REVEAL_BUTTON));
	const submit = screen.getAllByText(en.SENSITIVE_REVEAL_BUTTON).pop()!.closest("button")!;
	expect(submit.disabled).toBe(true);
	fireEvent.change(screen.getByLabelText(en.SENSITIVE_REVEAL_REASON_LABEL), { target: { value: "Customer ticket 4411" } });
	await act(async () => {
		fireEvent.click(submit);
	});
	expect(JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body)).toMatchObject({ reason: "Customer ticket 4411", start: 4 });
	expect(screen.getByText("ada@example.com")).toBeTruthy();
	act(() => {
		jest.advanceTimersByTime(REVEAL_SECONDS * 1000);
	});
	expect(screen.queryByText("ada@example.com")).toBeNull();
});
