/**
 * @jest-environment jsdom
 *
 * SHIELD: connector permissions — a role without Manage connectors sees each
 * connector change disabled, with a tooltip saying why, instead of a refusal
 * after the click.
 */
import { render, screen } from "@testing-library/react";
import { ConnectorManageAction, ConnectorManageProvider } from "@/components/(playground)/connectors/connector-manage-access";
import getMessage from "@/constants/messages";

const m = getMessage();

describe("ConnectorManageAction", () => {
	it("disables the action with the reason when the caller may not manage connectors", () => {
		const onClick = jest.fn();
		render(
			<ConnectorManageProvider value={false}>
				<ConnectorManageAction>
					<button type="button" onClick={onClick}>Add</button>
				</ConnectorManageAction>
			</ConnectorManageProvider>
		);
		const button = screen.getByRole("button", { name: "Add" });
		expect(button).toHaveProperty("disabled", true);
		expect(button.getAttribute("title")).toBe(m.CONNECTOR_MANAGE_DENIED_HINT);
		expect(screen.getByTestId("connector-manage-locked").getAttribute("title")).toBe(m.CONNECTOR_MANAGE_DENIED_HINT);
		button.click();
		expect(onClick).not.toHaveBeenCalled();
	});

	it("leaves the action alone when the caller may manage connectors", () => {
		render(
			<ConnectorManageProvider value>
				<ConnectorManageAction>
					<button type="button">Add</button>
				</ConnectorManageAction>
			</ConnectorManageProvider>
		);
		expect(screen.getByRole("button", { name: "Add" })).toHaveProperty("disabled", false);
		expect(screen.queryByTestId("connector-manage-locked")).toBeNull();
	});
});
