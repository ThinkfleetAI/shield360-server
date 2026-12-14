import { callerFromStack, tagQuery } from "@/lib/platform/clickhouse/caller-tag";

describe("ClickHouse caller tag", () => {
	it("names the first route on the stack, as built by Next", () => {
		const stack = [
			"Error",
			"    at currentCaller (/app/.next/server/chunks/8123.js:1:200)",
			"    at async listReleaseApps (/app/.next/server/chunks/8123.js:4:10)",
			"    at async GETHandler (/app/.next/server/app/api/telemetry/releases/route.js:1:900)",
		].join("\n");
		expect(callerFromStack(stack)).toBe("api/telemetry/releases");
	});

	it("names source routes in tests and dev, and pages", () => {
		expect(callerFromStack("at x (/repo/src/client/src/app/api/agents/materialize/route.ts:3:1)")).toBe("api/agents/materialize");
		expect(callerFromStack("at x (/app/.next/server/app/(playground)/finance/page.js:1:1)")).toBe("page/(playground)/finance");
		expect(callerFromStack("at x (C:\\app\\.next\\server\\app\\api\\costs\\[id]\\route.js:1:1)")).toBe("api/costs/[id]");
	});

	it("says background when no route is on the stack", () => {
		expect(callerFromStack("Error\n    at tick (/app/lib/scheduler/worker.js:1:1)")).toBe("background");
		expect(callerFromStack(undefined)).toBe("background");
	});

	it("appends the tag after the query, dropping a trailing semicolon, once", () => {
		const tagged = tagQuery("SELECT 1;  ", "api/x");
		expect(tagged).toBe("SELECT 1\n/* s360 caller=api/x */");
		expect(tagQuery(tagged, "api/y")).toBe(tagged);
	});

	it("cannot close the comment early", () => {
		expect(tagQuery("SELECT 1", "a*/b")).toBe("SELECT 1\n/* s360 caller=ab */");
	});

	it("keeps a trailing line comment from swallowing the tag", () => {
		expect(tagQuery("SELECT 1 -- note", "api/x")).toBe("SELECT 1 -- note\n/* s360 caller=api/x */");
	});
});
