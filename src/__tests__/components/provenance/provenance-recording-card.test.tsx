/** @jest-environment jsdom */
/**
 * SHIELD: activity provenance — the organisation's setting on screen. An
 * organisation that predates the default is prompted, with a button for an
 * administrator and a request to ask one for everyone else; the prompt
 * disappears where it records; the deployment's kill switch is explained,
 * with nothing to press.
 */
import "@testing-library/jest-dom";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

jest.mock("@/utils/api", () => ({ getRequestHeaders: (h: Record<string, string>) => h }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import ProvenanceRecordingCard from "@/components/(playground)/provenance/provenance-recording-card";
import getMessage from "@/constants/messages";

const m = getMessage();
const LEGACY_OFF = { enabled: false, source: "legacy", chosen: null, deploymentOff: false, suggestEnable: true, canEdit: true };

function serve(setting: Record<string, unknown>, after?: Record<string, unknown>) {
	const fetchMock = jest.fn(async (_url: string, init?: RequestInit) => ({
		ok: true,
		status: 200,
		json: async () => ({ data: init?.method === "PUT" ? after : setting }),
	}));
	(global as unknown as { fetch: unknown }).fetch = fetchMock;
	return fetchMock;
}

it("prompts an administrator of an organization that predates the default, and turns it on", async () => {
	const onChange = jest.fn();
	const fetchMock = serve(LEGACY_OFF, { ...LEGACY_OFF, enabled: true, source: "organisation", chosen: true, suggestEnable: false });
	render(<ProvenanceRecordingCard variant="prompt" onChange={onChange} />);
	await waitFor(() => expect(screen.getByText(m.PROVENANCE_PROMPT_TITLE)).toBeInTheDocument());
	expect(screen.getByText(m.PROVENANCE_SETTING_WHAT_IS_STORED)).toBeInTheDocument();
	fireEvent.click(screen.getByRole("button", { name: m.PROVENANCE_SETTING_TURN_ON }));
	await waitFor(() => expect(onChange).toHaveBeenCalledWith(true));
	expect(fetchMock).toHaveBeenLastCalledWith("/api/organisation/provenance", expect.objectContaining({ method: "PUT", body: JSON.stringify({ enabled: true }) }));
	// Recording now: the prompt goes away.
	await waitFor(() => expect(screen.queryByTestId("provenance-prompt")).not.toBeInTheDocument());
});

it("asks someone who may not change it to ask an administrator", async () => {
	serve({ ...LEGACY_OFF, canEdit: false });
	render(<ProvenanceRecordingCard variant="prompt" />);
	await waitFor(() => expect(screen.getByText(m.PROVENANCE_SETTING_ASK_ADMIN)).toBeInTheDocument());
	expect(screen.queryByRole("button", { name: m.PROVENANCE_SETTING_TURN_ON })).not.toBeInTheDocument();
});

it("shows nothing as a prompt where the organization records, and the state with an off switch on the manage card", async () => {
	const on = { enabled: true, source: "default", chosen: null, deploymentOff: false, suggestEnable: false, canEdit: true };
	serve(on);
	const { container, unmount } = render(<ProvenanceRecordingCard variant="prompt" />);
	await waitFor(() => expect(global.fetch).toHaveBeenCalled());
	expect(container).toBeEmptyDOMElement();
	unmount();
	render(<ProvenanceRecordingCard variant="manage" />);
	await waitFor(() => expect(screen.getByText(m.PROVENANCE_SETTING_ON_DEFAULT)).toBeInTheDocument());
	expect(screen.getByRole("button", { name: m.PROVENANCE_SETTING_TURN_OFF })).toBeInTheDocument();
});

it("explains the deployment's kill switch, with nothing to press", async () => {
	serve({ enabled: false, source: "deployment_off", chosen: true, deploymentOff: true, suggestEnable: false, canEdit: true });
	render(<ProvenanceRecordingCard variant="manage" />);
	await waitFor(() => expect(screen.getByText(m.PROVENANCE_SETTING_DEPLOYMENT_OFF)).toBeInTheDocument());
	expect(screen.queryByRole("button")).not.toBeInTheDocument();
});
