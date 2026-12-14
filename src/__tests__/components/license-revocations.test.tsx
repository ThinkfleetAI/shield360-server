/**
 * @jest-environment jsdom
 *
 * SHIELD: licensing — Settings → Licence → Revocation list: the list in force,
 * ignored lists and why, the online refresh setting, and adding a list.
 */

const mockFire = jest.fn();
jest.mock("@/utils/hooks/useFetchWrapper", () => ({
	__esModule: true,
	default: () => ({ fireRequest: mockFire, isLoading: false }),
}));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn(), loading: jest.fn() } }));

import { fireEvent, render, screen } from "@testing-library/react";
import LicenseRevocations from "@/components/(playground)/settings/license/license-revocations";
import * as m from "@/constants/messages/en";
import type { LicenseRevocationStatus } from "@/lib/licensing/types";

const NONE: LicenseRevocationStatus = { builtIn: 0, list: null, problems: [], online: { enabled: false, lastCheckedAt: null } };

beforeEach(() => mockFire.mockReset());

describe("LicenseRevocations", () => {
	it("says only the built-in revocations apply and online refresh is off", () => {
		render(<LicenseRevocations status={NONE} busy={false} onChanged={jest.fn()} />);
		expect(screen.getByText(m.LICENSE_REVOCATIONS_SOURCE_LABEL("none"))).toBeTruthy();
		expect(screen.getByText(m.LICENSE_REVOCATIONS_ONLINE_OFF)).toBeTruthy();
		expect((screen.getByText(m.LICENSE_REVOCATIONS_UPLOAD_SUBMIT).closest("button") as HTMLButtonElement).disabled).toBe(true);
	});

	it("shows the list in force and every list that was ignored", () => {
		const status: LicenseRevocationStatus = {
			builtIn: 2,
			list: { source: "image", sequence: 1760529600000, issuedAt: "2026-10-15T12:00:00.000Z", kid: "2026-09", count: 3 },
			problems: [{ source: "online", reason: "bad_signature" }],
			online: { enabled: true, lastCheckedAt: null },
		};
		render(<LicenseRevocations status={status} busy={false} onChanged={jest.fn()} />);
		expect(screen.getByText(m.LICENSE_REVOCATIONS_SOURCE_LABEL("image"))).toBeTruthy();
		expect(screen.getByText(m.LICENSE_REVOCATIONS_COUNT_VALUE(3, 2))).toBeTruthy();
		expect(screen.getByRole("alert").textContent).toBe(m.LICENSE_REVOCATIONS_PROBLEM("online", "bad_signature"));
		expect(screen.getByText(m.LICENSE_REVOCATIONS_ONLINE_ON(null))).toBeTruthy();
	});

	it("sends a pasted list to the upload route and reloads after it is accepted", () => {
		const onChanged = jest.fn();
		mockFire.mockImplementation(({ successCb }: { successCb: () => void }) => successCb());
		render(<LicenseRevocations status={NONE} busy={false} onChanged={onChanged} />);
		fireEvent.change(screen.getByPlaceholderText(m.LICENSE_REVOCATIONS_UPLOAD_PLACEHOLDER), { target: { value: " S360R1.abc.def " } });
		fireEvent.click(screen.getByText(m.LICENSE_REVOCATIONS_UPLOAD_SUBMIT));
		expect(mockFire).toHaveBeenCalledWith(
			expect.objectContaining({ requestType: "PUT", url: "/api/license/revocations", body: JSON.stringify({ list: "S360R1.abc.def" }) })
		);
		expect(onChanged).toHaveBeenCalled();
	});
});
