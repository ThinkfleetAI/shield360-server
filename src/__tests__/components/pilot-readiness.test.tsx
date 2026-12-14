/**
 * @jest-environment jsdom
 *
 * SHIELD: pilot readiness — a trial licence is announced in the banner with
 * its end date, and the collector setup screen warns, with how to fix it,
 * when this server cannot force-install the browser extension.
 */

jest.mock("next/link", () => ({ __esModule: true, default: ({ href, children, ...rest }: any) => <a href={href} {...rest}>{children}</a> }));

import { render, screen } from "@testing-library/react";
import LicenseBanner from "@/components/(playground)/license/license-banner";
import { LicenseStatusProvider } from "@/components/(playground)/license/license-status-provider";
import { SigningWarning } from "@/components/(playground)/collector/extension-policy";
import * as m from "@/constants/messages/en";
import type { LicenseBannerStatus } from "@/lib/licensing/types";

const banner = (status: LicenseBannerStatus) =>
	render(
		<LicenseStatusProvider snapshot={{ required: true, banner: status }}>
			<LicenseBanner />
		</LicenseStatusProvider>
	);

describe("license banner", () => {
	it("announces a valid trial with its end date", () => {
		banner({ required: true, state: "valid", daysLeft: 30, trial: { expiresAt: "2026-11-14T23:59:59.000Z" } });
		expect(screen.getByRole("status").textContent).toContain(m.LICENSE_TRIAL_ENDS("2026-11-14"));
	});

	it("adds the expiring notice after the trial label", () => {
		banner({ required: true, state: "expiring", daysLeft: 5, trial: { expiresAt: "2026-11-14T23:59:59.000Z" } });
		const text = screen.getByRole("status").textContent || "";
		expect(text).toContain(m.LICENSE_TRIAL_ENDS("2026-11-14"));
		expect(text).toContain(m.LICENSE_BANNER("expiring", 5));
	});

	it("shows nothing for a valid license that is not a trial", () => {
		const { container } = banner({ required: true, state: "valid", daysLeft: 300 });
		expect(container.textContent).toBe("");
	});
});

describe("extension signing warning", () => {
	const base = { available: true, signed: false, id: null, version: "0.1.0", baseUrl: null, updateUrl: null };

	it("explains an unsigned build and how to fix it", () => {
		render(<SigningWarning info={{ ...base, signingProblem: "unsigned_build" }} />);
		expect(screen.getByRole("alert").textContent).toContain(m.COLLECTOR_SETUP_EXTENSION_SIGNING_TITLE);
		expect(screen.getByText(m.COLLECTOR_SETUP_EXTENSION_SIGNING_REASON("unsigned_build"))).toBeTruthy();
		for (const step of m.COLLECTOR_SETUP_EXTENSION_SIGNING_FIX) expect(screen.getByText(step)).toBeTruthy();
	});

	it("explains a missing .crx and an unknown ID differently", () => {
		const { unmount } = render(<SigningWarning info={{ ...base, signingProblem: "crx_missing" }} />);
		expect(screen.getByText(m.COLLECTOR_SETUP_EXTENSION_SIGNING_REASON("crx_missing"))).toBeTruthy();
		unmount();
		render(<SigningWarning info={{ ...base, signingProblem: "id_unknown" }} />);
		expect(screen.getByText(m.COLLECTOR_SETUP_EXTENSION_SIGNING_FIX_ID[0])).toBeTruthy();
	});

	it("points at the Web Store copy when there is a listing", () => {
		render(<SigningWarning info={{ ...base, signingProblem: "unsigned_build", storeId: "ponmlkjihgfedcbaponmlkjihgfedcba" }} />);
		expect(screen.getByText(m.COLLECTOR_SETUP_EXTENSION_SIGNING_FIX_STORE[0])).toBeTruthy();
	});
});
