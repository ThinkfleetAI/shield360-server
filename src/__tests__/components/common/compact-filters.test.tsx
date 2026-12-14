/** @jest-environment jsdom */
import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { CompactFilters, FILTER_SELECT_CLASSES, FilterChip, MoreFilters, MoreFiltersField } from "@/components/common/compact-filters";

// SHIELD: compact filters — pick-lists inline, free-text fields behind
// "More filters" (applied with the button or Enter), each one in use shown as
// a chip that clears it.

function Harness({ onApply }: { onApply: (filters: Record<string, string>) => void }) {
	const [draft, setDraft] = useState<Record<string, string>>({});
	const [applied, setApplied] = useState<Record<string, string>>({ path: "/admin" });
	const apply = (next: Record<string, string>) => {
		const clean = Object.fromEntries(Object.entries(next).filter(([, v]) => v));
		setApplied(clean);
		onApply(clean);
	};
	const fields: [string, string][] = [
		["host", "Host"],
		["path", "Path"],
	];
	return (
		<CompactFilters label="Filter events" trailing={<button type="button">Clear filters</button>}>
			<select aria-label="Decision" className={FILTER_SELECT_CLASSES}>
				<option value="">Any decision</option>
			</select>
			<MoreFilters active={fields.filter(([k]) => applied[k]).length} onApply={() => apply({ ...applied, ...draft })}>
				{fields.map(([k, label]) => (
					<MoreFiltersField key={k} label={label} value={draft[k] ?? ""} onChange={(v) => setDraft((d) => ({ ...d, [k]: v }))} />
				))}
			</MoreFilters>
			{fields
				.filter(([k]) => applied[k])
				.map(([k, label]) => (
					<FilterChip key={k} label={label} value={applied[k]} onClear={() => apply({ ...applied, [k]: "" })} />
				))}
		</CompactFilters>
	);
}

describe("compact filters", () => {
	it("keeps the pick-lists inline and the text fields behind More filters", () => {
		render(<Harness onApply={jest.fn()} />);
		const group = screen.getByRole("group", { name: "Filter events" });
		expect(group.className).toContain("flex-wrap");
		expect(screen.getByLabelText("Decision").className).toContain("w-auto");
		expect(screen.getByLabelText("Decision").className).not.toContain("w-full");
		expect(screen.queryByLabelText("Host")).toBeNull();
		// One text filter is in use: the button counts it and its chip shows it.
		expect(screen.getByRole("button", { name: /More filters\s*1/ })).toBeTruthy();
		expect(screen.getByText("/admin")).toBeTruthy();
	});

	it("applies the typed fields from the popover and clears a filter from its chip", () => {
		const onApply = jest.fn();
		render(<Harness onApply={onApply} />);
		fireEvent.click(screen.getByRole("button", { name: /More filters/ }));
		fireEvent.change(screen.getByLabelText("Host"), { target: { value: "app.example.test" } });
		fireEvent.click(screen.getByRole("button", { name: "Apply" }));
		expect(onApply).toHaveBeenLastCalledWith({ path: "/admin", host: "app.example.test" });
		expect(screen.getByText("app.example.test")).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "Remove filter Path" }));
		expect(onApply).toHaveBeenLastCalledWith({ host: "app.example.test" });
		expect(screen.queryByText("/admin")).toBeNull();
	});
});
