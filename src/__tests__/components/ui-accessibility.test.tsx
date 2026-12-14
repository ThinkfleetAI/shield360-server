/**
 * @jest-environment jsdom
 */
import { render, screen } from "@testing-library/react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { Select, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";

// Focus-visible indicators applied consistently so keyboard users can identify
// focus. Since the Untitled UI restyle, form fields turn their border and a
// 1px ring brand-colored (2px of brand in all) and buttons/tabs draw a 2px
// brand outline.
const FOCUS_RING_CLASSES = [
	"focus-visible:outline-hidden",
	"focus-visible:border-border-brand",
	"focus-visible:ring-1",
	"focus-visible:ring-brand",
];
const FOCUS_OUTLINE_CLASSES = ["focus-visible:outline-2", "focus-visible:outline-brand"];

function hasAllClasses(el: HTMLElement, classes: string[]): boolean {
	return classes.every((cls) => el.classList.contains(cls));
}

describe("Input accessibility", () => {
	it("renders a visible focus ring for keyboard navigation", () => {
		render(<Input placeholder="test" />);
		const input = screen.getByPlaceholderText("test");
		expect(hasAllClasses(input, FOCUS_RING_CLASSES)).toBe(true);
	});
});

describe("Textarea accessibility", () => {
	it("renders a visible focus ring for keyboard navigation", () => {
		render(<Textarea placeholder="test" />);
		const textarea = screen.getByPlaceholderText("test");
		expect(hasAllClasses(textarea, FOCUS_RING_CLASSES)).toBe(true);
	});
});

describe("TabsTrigger accessibility", () => {
	it("renders a visible focus ring for keyboard navigation", () => {
		render(
			<Tabs defaultValue="a">
				<TabsList>
					<TabsTrigger value="a">Tab A</TabsTrigger>
				</TabsList>
				<TabsContent value="a">Content A</TabsContent>
			</Tabs>
		);
		const trigger = screen.getByRole("tab", { name: "Tab A" });
		expect(hasAllClasses(trigger, FOCUS_OUTLINE_CLASSES)).toBe(true);
	});
});

describe("SelectTrigger accessibility", () => {
	it("renders a visible focus ring for keyboard navigation", () => {
		render(
			<Select>
				<SelectTrigger aria-label="Choose">
					<SelectValue placeholder="Choose" />
				</SelectTrigger>
			</Select>
		);
		const trigger = screen.getByRole("combobox", { name: "Choose" });
		expect(hasAllClasses(trigger, FOCUS_RING_CLASSES)).toBe(true);
		expect(trigger.className).not.toContain("focus:outline-hidden");
	});
});

describe("Alert destructive variant accessibility", () => {
	it("owns a fill so 14px error text clears WCAG AA on any parent", () => {
		render(
			<Alert variant="destructive">
				<AlertTitle>Error</AlertTitle>
				<AlertDescription>Something went wrong.</AlertDescription>
			</Alert>
		);
		const alert = screen.getByRole("alert");
		// The query debugger sits on stone-100. Transparent red-600 text there
		// is 4.43:1. The Untitled utility tokens give red-700 on red-50 in light
		// mode and red-300 on red-950 in dark mode, both well above 4.5:1.
		expect(
			hasAllClasses(alert, [
				"bg-utility-red-50",
				"text-utility-red-700",
				"[&>svg]:text-utility-red-700",
			])
		).toBe(true);
		expect(alert.className).not.toContain("dark:text-red-900");
		expect(alert.className).not.toContain("text-red-600");
		expect(alert.className).not.toContain("text-red-500");
	});

	it("does not contain the invalid dark:dark: duplicate class", () => {
		render(
			<Alert variant="destructive">
				<AlertDescription>Error details.</AlertDescription>
			</Alert>
		);
		const alert = screen.getByRole("alert");
		expect(alert.className).not.toContain("dark:dark:");
	});
});
