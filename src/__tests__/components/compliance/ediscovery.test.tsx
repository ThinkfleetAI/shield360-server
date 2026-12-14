/** @jest-environment jsdom */
import { render, screen, waitFor } from "@testing-library/react";
import Ediscovery from "@/components/(playground)/compliance/ediscovery";
import getMessage from "@/constants/messages";

jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));

const respond = (status: number, body: unknown) =>
	(global.fetch = jest.fn(async () => ({ ok: status < 400, status, json: async () => body })) as unknown as typeof fetch);

const m = getMessage();
const overview = (over: object) => ({ data: { cases: [], sources: [], sensitiveTypes: [], freeHolds: [], canManage: true, ...over } });

describe("eDiscovery screen", () => {
	it("offers a manager a new case when there are none", async () => {
		respond(200, overview({}));
		render(<Ediscovery />);
		expect(await screen.findByText(m.EDISCOVERY_NO_CASES_TITLE)).toBeTruthy();
		expect(screen.getByText(m.EDISCOVERY_NEW_CASE)).toBeTruthy();
	});

	it("tells a reviewer to ask to be added, without the new-case button", async () => {
		respond(200, overview({ canManage: false }));
		render(<Ediscovery />);
		expect(await screen.findByText(m.EDISCOVERY_NO_CASES_MEMBER)).toBeTruthy();
		expect(screen.queryByText(m.EDISCOVERY_NEW_CASE)).toBeNull();
	});

	it("lists cases with their status", async () => {
		respond(200, overview({ cases: [{ id: "caseaaaaaaaaaa", name: "Acme v. Example", matter: "CV-1", status: "closed", createdAt: "2026-10-01T00:00:00Z", holdCount: 2, reviewSetCount: 1, memberCount: 3 }] }));
		render(<Ediscovery />);
		expect(await screen.findByText("Acme v. Example")).toBeTruthy();
		expect(screen.getByText(m.EDISCOVERY_STATUS("closed"))).toBeTruthy();
	});

	it("shows the server's refusal", async () => {
		respond(403, { err: m.EDISCOVERY_FORBIDDEN });
		render(<Ediscovery />);
		await waitFor(() => expect(screen.getByText(m.EDISCOVERY_FORBIDDEN)).toBeTruthy());
	});
});
