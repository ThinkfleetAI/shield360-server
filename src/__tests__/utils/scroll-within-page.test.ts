/**
 * @jest-environment jsdom
 *
 * SHIELD: jumping to a section scrolls only the page's own scroll area, never
 * the app frame around it (overflow hidden). scrollIntoView scrolled both,
 * which slid the whole app up on Policies & rules and left a blank band.
 */
import { scrollContainerOf, scrollWithinPage, targetScrollTop } from "@/utils/scroll-within-page";

function box(el: HTMLElement, rect: { top: number; height: number }, size?: { client: number; scroll: number }) {
	el.getBoundingClientRect = () => ({ top: rect.top, height: rect.height, bottom: rect.top + rect.height, left: 0, right: 0, width: 0, x: 0, y: rect.top, toJSON: () => ({}) }) as DOMRect;
	if (size) {
		Object.defineProperty(el, "clientHeight", { configurable: true, value: size.client });
		Object.defineProperty(el, "scrollHeight", { configurable: true, value: size.scroll });
	}
}

describe("targetScrollTop", () => {
	it("puts the element at the top for start, in the middle for center", () => {
		expect(targetScrollTop(100, 600, 400, 50, "start")).toBe(500);
		expect(targetScrollTop(100, 600, 400, 50, "center")).toBe(225);
	});

	it("moves only as far as needed for nearest, and not at all when already in view", () => {
		expect(targetScrollTop(0, 600, 100, 50, "nearest")).toBeNull();
		expect(targetScrollTop(0, 600, 700, 50, "nearest")).toBe(150);
		expect(targetScrollTop(300, 600, -40, 50, "nearest")).toBe(260);
	});
});

describe("scrollWithinPage", () => {
	it("scrolls the page's own area and leaves the overflow-hidden app frame alone", () => {
		document.body.innerHTML = `
			<div id="frame" style="overflow: hidden; height: 800px">
				<div id="page" style="overflow-y: auto; height: 700px">
					<section id="target">Sensitive data</section>
				</div>
			</div>`;
		const frame = document.getElementById("frame")!;
		const page = document.getElementById("page")!;
		const target = document.getElementById("target")!;
		box(frame, { top: 0, height: 800 }, { client: 800, scroll: 2000 });
		box(page, { top: 100, height: 700 }, { client: 700, scroll: 3000 });
		box(target, { top: 1300, height: 200 });
		page.scrollTo = jest.fn();
		frame.scrollTo = jest.fn();
		window.scrollTo = jest.fn();

		expect(scrollContainerOf(target)).toBe(page);
		scrollWithinPage(target, { behavior: "smooth", block: "start" });

		expect(page.scrollTo).toHaveBeenCalledWith({ top: 1200, behavior: "smooth" });
		expect(frame.scrollTo).not.toHaveBeenCalled();
		expect(window.scrollTo).not.toHaveBeenCalled();
		expect(frame.scrollTop).toBe(0);
	});

	it("falls back to the window when nothing inside scrolls, and ignores a missing element", () => {
		document.body.innerHTML = `<section id="target">x</section>`;
		const target = document.getElementById("target")!;
		box(target, { top: 900, height: 100 });
		window.scrollTo = jest.fn();
		scrollWithinPage(target, { block: "start" });
		expect(window.scrollTo).toHaveBeenCalledWith({ top: 900, behavior: "auto" });
		expect(() => scrollWithinPage(null)).not.toThrow();
	});
});
