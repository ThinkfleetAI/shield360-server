/**
 * @jest-environment jsdom
 *
 * SHIELD: Compliance → EU AI Act — the AI systems list says when there is
 * nothing to classify, shows each system's class and what Art. 50, Art. 27,
 * Art. 49 and Annex IV still need, offers the Annex IV pack only for a
 * high-risk system the organisation provides, and locks the form for a role
 * that cannot change it.
 */

jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));

import { render, screen } from "@testing-library/react";
import { EuSystems } from "@/components/(playground)/compliance/eu-ai-act-systems";
import { ObligationBadge } from "@/components/(playground)/compliance/eu-ai-act";
import getMessage from "@/constants/messages";
import type { SystemView } from "@/lib/platform/governance/eu-ai-act";
import { annexIvRows } from "@/lib/platform/governance/eu-ai-act/tech-doc";
import { euSystem } from "../../../../test-support/controls-evidence";

const m = getMessage();
const ctx = { oversightAssessed: true, riskAssessed: true, evaluationsRunning: true, redTeamed: false, injectionOn: true };
const view = (patch: Partial<SystemView> = {}): SystemView => ({ ...euSystem(), annexIv: null, friaRequired: false, friaMissing: null, registrationRequired: false, ...patch });

describe("EuSystems", () => {
	it("says when there is no AI system to classify", () => {
		render(<EuSystems systems={[]} canManage onSaved={() => undefined} />);
		expect(screen.getByText(m.EU_SYSTEMS_EMPTY)).toBeTruthy();
	});

	it("shows each system's class and what it still needs, with the Annex IV pack only for a high-risk system provided", () => {
		const provided = view({ assetKey: "otel:hiring", assetName: "cv-screener", riskClass: "high_risk", systemRole: "provider", annexIiiArea: "employment", registrationRequired: true });
		provided.annexIv = annexIvRows(provided, ctx);
		render(
			<EuSystems
				systems={[provided, view({ assetName: "support-bot", riskClass: "limited", transparency: { interacts: true } }), view({ assetKey: "otel:new", assetName: "new-agent", riskClass: "unclassified" })]}
				canManage={false}
				onSaved={() => undefined}
			/>
		);
		expect(screen.getByText(m.EU_SYSTEMS_SUMMARY(3, 1))).toBeTruthy();
		expect(screen.getByText(m.EU_RISK_CLASS_LABELS.high_risk)).toBeTruthy();
		expect(screen.getByText(m.EU_RISK_CLASS_LABELS.unclassified)).toBeTruthy();
		expect(screen.getByText(new RegExp(m.EU_NOTE_NOT_REGISTERED))).toBeTruthy();
		expect(screen.getByText(new RegExp(m.EU_NOTE_ANNEX_IV_MISSING(19)))).toBeTruthy();
		expect(screen.getByText(m.EU_NOTE_TRANSPARENCY_MISSING)).toBeTruthy();
		expect(screen.getAllByText(m.EU_TECH_DOC_DOWNLOAD)).toHaveLength(1);
		// A role that cannot change it sees a lock, not a pencil.
		expect(screen.getAllByLabelText(/Classify/)).toHaveLength(3);
	});
});

describe("ObligationBadge", () => {
	it("labels every status", () => {
		for (const status of ["met", "attested", "partial", "gap", "no_evidence", "not_applicable"] as const) {
			const { unmount } = render(<ObligationBadge status={status} />);
			expect(screen.getByText(m.EU_STATUS_LABELS[status])).toBeTruthy();
			unmount();
		}
	});
});
