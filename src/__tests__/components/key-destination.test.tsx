/**
 * @jest-environment jsdom
 */
import { render, screen } from "@testing-library/react";
import KeyDestination, { keyDestination } from "@/components/(playground)/common/key-destination";
import type { DatabaseConfigWithActive } from "@/constants/dbConfig";

// SHIELD: the key pages say which database new keys will send to.

let list: Partial<DatabaseConfigWithActive>[] | undefined = [];
jest.mock("@/store", () => ({ useRootStore: (selector: (s: unknown) => unknown) => selector({ databaseConfig: { list } }) }));
const fetchList = jest.fn();
jest.mock("@/helpers/client/database-config", () => ({ fetchDatabaseConfigList: (...args: unknown[]) => fetchList(...args) }));

const tenant = { id: "t", name: "Default DB", projectId: "p", environment: "production", database: "shield360_t_p", isCurrent: false };
const shared = { id: "s", name: "Platform DB (bundled collector)", projectId: "p", environment: "production", database: "shield360", isCurrent: true };

describe("KeyDestination", () => {
	it("names the current config and its database", () => {
		list = [{ ...tenant, isCurrent: true }];
		render(<KeyDestination />);
		expect(screen.getByText("Default DB")).toBeInTheDocument();
		expect(screen.getByText("shield360_t_p")).toBeInTheDocument();
		expect(screen.queryByText(/has 2 databases/)).not.toBeInTheDocument();
	});

	it("warns when the environment has more than one database — the state that sent Dashful's key to the shared one", () => {
		list = [tenant, shared];
		render(<KeyDestination />);
		expect(screen.getByText("Platform DB (bundled collector)")).toBeInTheDocument();
		expect(screen.getByText("shield360")).toBeInTheDocument();
		expect(screen.getByText(/has 2 databases for "production"/)).toBeInTheDocument();
	});

	it("says so when nothing is selected", () => {
		list = [];
		render(<KeyDestination />);
		expect(screen.getByText(/No database is selected/)).toBeInTheDocument();
	});

	it("loads the configs when the page was opened directly, and does not warn while they load", () => {
		list = undefined;
		fetchList.mockClear();
		render(<KeyDestination />);
		expect(fetchList).toHaveBeenCalledTimes(1);
		expect(screen.queryByText(/No database is selected/)).not.toBeInTheDocument();
	});

	it("falls back to the first config when none is marked current", () => {
		expect(keyDestination([tenant as unknown as DatabaseConfigWithActive]).current?.id).toBe("t");
	});

	it("names the selected environment's config, not the one flagged current", () => {
		const staging = { ...tenant, id: "st", name: "Staging DB", environment: "staging", isCurrent: false };
		const configs = [{ ...tenant, isCurrent: true }, staging] as unknown as DatabaseConfigWithActive[];
		expect(keyDestination(configs, "staging").current?.id).toBe("st");
		expect(keyDestination(configs, "qa").current).toBeNull();
	});
});
