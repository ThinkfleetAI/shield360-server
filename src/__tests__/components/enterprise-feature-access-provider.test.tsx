/** @jest-environment jsdom */
import { act, render, screen } from "@testing-library/react";
import {
	EnterpriseFeatureAccessProvider,
	useEnterpriseFeatureAccess,
} from "@/components/enterprise-feature-access-provider";
import { useIsNavLinkLocked } from "@/features/nav-locks";
import { announceIfUpgradeRequired } from "@/utils/upgrade-required";
import * as messages from "@/constants/messages/en";

jest.mock("next/link", () => ({
	__esModule: true,
	default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));

function Probe({ link, feature }: { link: string; feature: string }) {
	const { hasFeatureAccess } = useEnterpriseFeatureAccess();
	const locked = useIsNavLinkLocked(link);
	return (
		<p>
			{locked ? "locked" : "open"} {hasFeatureAccess(feature) ? "included" : "excluded"}
		</p>
	);
}

describe("feature access in the UI", () => {
	it("shows everything with the empty snapshot CE sends", () => {
		render(
			<EnterpriseFeatureAccessProvider snapshot={{ accounts: [], selectedAccountId: "", accessByAccountId: {} }}>
				<Probe link="/compliance/legal-holds" feature="legal_hold" />
			</EnterpriseFeatureAccessProvider>
		);
		expect(screen.getByText("open included")).toBeTruthy();
	});

	it("locks what the hosted plan leaves out", () => {
		render(
			<EnterpriseFeatureAccessProvider
				snapshot={{
					accounts: [{ id: "org-1", name: "Acme", role: "owner" }],
					selectedAccountId: "org-1",
					accessByAccountId: { "org-1": { legal_hold: false, audit_log: true } },
					lockedRoutePrefixes: ["/compliance/legal-holds"],
				}}
			>
				<Probe link="/compliance/legal-holds" feature="legal_hold" />
				<Probe link="/compliance/audit-log" feature="audit_log" />
			</EnterpriseFeatureAccessProvider>
		);
		expect(screen.getByText("locked excluded")).toBeTruthy();
		expect(screen.getByText("open included")).toBeTruthy();
	});

	it("opens the upgrade prompt, linking to Billing, on a 402 that asks for an upgrade", async () => {
		render(
			<EnterpriseFeatureAccessProvider snapshot={{ accounts: [], selectedAccountId: "", accessByAccountId: {} }}>
				<span />
			</EnterpriseFeatureAccessProvider>
		);
		act(() => announceIfUpgradeRequired(402, { err: "Your plan includes 1 seat.", upgrade: true, limit: "seats" }));
		expect(await screen.findByText("Your plan includes 1 seat.")).toBeTruthy();
		expect(screen.getByText(messages.UPGRADE_PROMPT_CTA).closest("a")?.getAttribute("href")).toBe("/settings/billing");
	});

	it("ignores errors that are not upgrade prompts", () => {
		render(
			<EnterpriseFeatureAccessProvider snapshot={{ accounts: [], selectedAccountId: "", accessByAccountId: {} }}>
				<span />
			</EnterpriseFeatureAccessProvider>
		);
		act(() => announceIfUpgradeRequired(402, { err: "x" }));
		act(() => announceIfUpgradeRequired(403, { err: "x", upgrade: true }));
		expect(screen.queryByText(messages.UPGRADE_PROMPT_TITLE)).toBeNull();
	});
});
