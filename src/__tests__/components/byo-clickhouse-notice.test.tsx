/** @jest-environment jsdom */
// SHIELD: four-pillar billing (OWNER 2026-11-18) — an environment still on a
// customer's own ClickHouse in Shield360 Cloud: its admins are told it is no
// longer supported, that it keeps working, and how to reach support.
import { render, screen } from "@testing-library/react";
import ByoClickHouseNotice from "@/components/(playground)/telemetry-source/byo-clickhouse-notice";
import getMessage from "@/constants/messages";

it("names the environments and links to support", () => {
	const m = getMessage();
	render(<ByoClickHouseNotice environments={[{ id: "db-own", name: "Acme CH", environment: "production" }]} />);
	const notice = screen.getByTestId("byo-clickhouse-notice");
	expect(notice.textContent).toContain(m.BYO_CLICKHOUSE_NOTICE_TITLE);
	expect(notice.textContent).toContain("Acme CH (production)");
	expect(notice.textContent).toContain("keeps working");
	expect(screen.getByText(m.BYO_CLICKHOUSE_NOTICE_CONTACT).getAttribute("href")).toBe(m.BYO_CLICKHOUSE_SUPPORT_URL);
});

it("shows nothing when every environment is on Shield360-managed ClickHouse", () => {
	const { container } = render(<ByoClickHouseNotice environments={[]} />);
	expect(container.innerHTML).toBe("");
});
