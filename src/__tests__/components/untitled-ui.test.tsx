/**
 * @jest-environment jsdom
 *
 * SHIELD: the Untitled UI base components render on the app's React 18 and use
 * the Untitled surface tokens, not Shield360's orange `bg-primary`.
 */
import { render, screen } from "@testing-library/react";
import { Table } from "@/components/application/table/table";
import { Tabs } from "@/components/application/tabs/tabs";
import { Badge } from "@/components/base/badges/badges";
import { Button } from "@/components/base/buttons/button";
import { Checkbox } from "@/components/base/checkbox/checkbox";
import { Input } from "@/components/base/input/input";
import { Select } from "@/components/base/select/select";
import { TextArea } from "@/components/base/textarea/textarea";
import { Toggle } from "@/components/base/toggle/toggle";

// Test fixtures only; screens take their text from constants/messages.
const ITEMS = [
	{ id: "one", label: "One" },
	{ id: "two", label: "Two" },
];

describe("Untitled UI base components", () => {
	it("renders a primary button on the brand token", () => {
		render(<Button color="primary">Save</Button>);
		const button = screen.getByRole("button", { name: "Save" });
		expect(button.className).toContain("bg-brand-solid");
		expect(button.className).not.toMatch(/(^|\s)bg-primary(\s|$)/);
	});

	it("renders a secondary button on the Untitled surface, not the Shield360 orange", () => {
		render(<Button color="secondary">Cancel</Button>);
		const button = screen.getByRole("button", { name: "Cancel" });
		expect(button.className).toContain("bg-bg-primary");
		expect(button.className).not.toMatch(/(^|\s)bg-primary(\s|$)/);
	});

	it("renders a badge", () => {
		render(
			<Badge type="pill-color" color="success" size="sm">
				Healthy
			</Badge>,
		);
		expect(screen.getByText("Healthy")).toBeInTheDocument();
	});

	it("renders a labelled input with a hint", () => {
		render(<Input label="Name" placeholder="Your name" hint="Shown to your team" />);
		const input = screen.getByLabelText(/^Name/);
		expect(input).toHaveAttribute("placeholder", "Your name");
		expect(screen.getByText("Shown to your team")).toBeInTheDocument();
	});

	it("renders a labelled text area", () => {
		render(<TextArea label="Notes" />);
		expect(screen.getByLabelText(/^Notes/)).toBeInTheDocument();
	});

	it("renders a select trigger with its placeholder", () => {
		render(
			<Select label="Choice" placeholder="Pick one" items={ITEMS}>
				{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
			</Select>,
		);
		expect(screen.getByText("Pick one")).toBeInTheDocument();
	});

	it("renders a checkbox and a toggle", () => {
		render(
			<>
				<Checkbox label="Agree" />
				<Toggle label="Enabled" />
			</>,
		);
		expect(screen.getByRole("checkbox", { name: "Agree" })).toBeInTheDocument();
		expect(screen.getByRole("switch", { name: "Enabled" })).toBeInTheDocument();
	});

	it("renders tabs with the first one selected", () => {
		render(
			<Tabs>
				<Tabs.List type="button-gray" items={ITEMS}>
					{(tab) => <Tabs.Item {...tab} />}
				</Tabs.List>
				<Tabs.Panel id="one">First panel</Tabs.Panel>
				<Tabs.Panel id="two">Second panel</Tabs.Panel>
			</Tabs>,
		);
		expect(screen.getByRole("tab", { name: "One" })).toHaveAttribute("aria-selected", "true");
		expect(screen.getByText("First panel")).toBeInTheDocument();
	});

	it("renders a table", () => {
		render(
			<Table aria-label="People">
				<Table.Header>
					<Table.Head id="name" label="Name" isRowHeader />
					<Table.Head id="role" label="Role" />
				</Table.Header>
				<Table.Body items={[{ id: "a", name: "Ada", role: "Admin" }]}>
					{(row) => (
						<Table.Row id={row.id}>
							<Table.Cell>{row.name}</Table.Cell>
							<Table.Cell>{row.role}</Table.Cell>
						</Table.Row>
					)}
				</Table.Body>
			</Table>,
		);
		expect(screen.getByRole("grid", { name: "People" })).toBeInTheDocument();
		expect(screen.getByRole("rowheader", { name: "Ada" })).toBeInTheDocument();
	});
});
