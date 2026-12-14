/**
 * @jest-environment jsdom
 */
import { render, screen } from "@testing-library/react";
import { SlideoutMenu } from "@/components/application/slideout-menus/slideout-menu";

// The panel's width class must narrow only the sliding panel. When it also reached
// the full-screen overlay, a narrowed panel opened at the left edge, over the sidebar.
describe("SlideoutMenu", () => {
	it("applies className to the sliding panel, not the full-screen overlay", () => {
		render(
			<SlideoutMenu isOpen className="max-w-md" aria-label="Details">
				<SlideoutMenu.Content>
					<p>body</p>
				</SlideoutMenu.Content>
			</SlideoutMenu>,
		);

		const dialog = screen.getByRole("dialog", { name: "Details" });
		const panel = dialog.parentElement as HTMLElement;
		const overlay = panel.parentElement as HTMLElement;

		expect(panel.className).toContain("max-w-md");
		expect(panel.className).toContain("right-0");
		expect(overlay.className).not.toContain("max-w-md");
		expect(overlay.className).toContain("inset-0");
		expect(overlay.className).toContain("justify-end");
	});
});
