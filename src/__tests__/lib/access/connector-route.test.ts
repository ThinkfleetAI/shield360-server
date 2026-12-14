/**
 * @jest-environment node
 */
jest.mock("@/lib/access/route-access", () => ({ requireRouteAccess: jest.fn(async () => null) }));
jest.mock("@/lib/audit/route", () => ({ withAudit: jest.fn((handler: unknown) => handler) }));

import { requireRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { CONNECTOR_ACCESS_KEYS, readJsonObject, withConnectorAccess, withConnectorAudit } from "@/lib/access/connector-route";

const requireAccess = requireRouteAccess as jest.Mock;
const request = () => new Request("http://x/api/connectors", { method: "POST" });

describe("connector route wrappers", () => {
	beforeEach(() => jest.clearAllMocks());

	it.each(Object.entries(CONNECTOR_ACCESS_KEYS))("%s checks %s before the handler runs", async (action, key) => {
		const handler = jest.fn(async () => Response.json({ ok: true }));
		const wrapped = withConnectorAccess(action as keyof typeof CONNECTOR_ACCESS_KEYS, handler) as unknown as (r: Request, c: unknown) => Promise<Response>;
		const req = request();
		expect((await wrapped(req, {})).status).toBe(200);
		expect(requireAccess).toHaveBeenCalledWith(key, req);
		expect(handler).toHaveBeenCalledWith(req, {});
	});

	it("answers the refusal and never runs the handler when the role does not allow it", async () => {
		requireAccess.mockResolvedValueOnce(Response.json({ err: "no" }, { status: 403 }));
		const handler = jest.fn();
		const wrapped = withConnectorAccess("delete", handler) as unknown as (r: Request, c: unknown) => Promise<Response>;
		expect((await wrapped(request(), {})).status).toBe(403);
		expect(handler).not.toHaveBeenCalled();
	});

	it("audits through withAudit", () => {
		const handler = jest.fn();
		withConnectorAudit(handler);
		expect(withAudit).toHaveBeenCalledWith(handler);
	});

	it("reads only a JSON object as a body", async () => {
		const body = (text: string) => new Request("http://x", { method: "POST", body: text });
		expect(await readJsonObject(body("{\"a\":1}"))).toEqual({ a: 1 });
		expect(await readJsonObject(body("{oops"))).toBeNull();
		expect(await readJsonObject(body("[1]"))).toBeNull();
		expect(await readJsonObject(body("null"))).toBeNull();
		expect(await readJsonObject(body("\"text\""))).toBeNull();
	});
});
