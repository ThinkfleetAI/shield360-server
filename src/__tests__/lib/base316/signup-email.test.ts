/**
 * @jest-environment node
 */
const mockFindUnique = jest.fn();
const mockUpdateMany = jest.fn();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return { user: { findUnique: (...a: unknown[]) => mockFindUnique(...a), updateMany: (...a: unknown[]) => mockUpdateMany(...a) } };
	},
}));
const mockSession = jest.fn();
jest.mock("next-auth/next", () => ({ getServerSession: () => mockSession() }));
jest.mock("@/app/auth", () => ({ authOptions: {} }));
const mockResolve = jest.fn();
jest.mock("@/lib/base316/server", () => ({ resolveSession: (...a: unknown[]) => mockResolve(...a) }));

import getMessage from "@/constants/messages";
import { signupEmailRefusal } from "@/lib/base316/signup-email";
import { setMailRecordLookupForTests } from "@/lib/email-reputation";

const m = getMessage();
const errOf = async (res: Response | null) => (res ? ((await res.json()) as { err: string }).err : null);

beforeEach(() => {
	jest.clearAllMocks();
	mockFindUnique.mockResolvedValue({ emailVerified: new Date() });
	mockSession.mockResolvedValue({ base316Token: "tok" });
	mockResolve.mockResolvedValue({ emailVerified: false });
	mockUpdateMany.mockResolvedValue({ count: 1 });
	setMailRecordLookupForTests(async (domain) => (domain === "nomx.example.org" ? "none" : "found"));
});
afterAll(() => setMailRecordLookupForTests(null));

describe("organization creation: sign-up email policy", () => {
	it("refuses the probe accounts' disposable domains, and subdomains of them", async () => {
		for (const email of ["sectest.probe.37395@mailinator.com", "probeu7b77zht@fldubai.com", "x@inbox.mailinator.com"]) {
			const res = await signupEmailRefusal({ userId: "u", email });
			expect(res?.status).toBe(403);
			expect(await errOf(res)).toBe(m.ORGANISATION_EMAIL_NOT_ACCEPTED);
		}
	});

	it("refuses a domain that cannot receive mail, and a malformed address", async () => {
		expect(await errOf(await signupEmailRefusal({ userId: "u", email: "a@nomx.example.org" }))).toBe(m.ORGANISATION_EMAIL_NOT_ACCEPTED);
		expect(await errOf(await signupEmailRefusal({ userId: "u", email: "a@[127.0.0.1]" }))).toBe(m.ORGANISATION_EMAIL_NOT_ACCEPTED);
		expect(await errOf(await signupEmailRefusal({ userId: "u", email: "" }))).toBe(m.ORGANISATION_EMAIL_NOT_ACCEPTED);
	});

	it("lets a verified person through, Gmail dots included", async () => {
		expect(await signupEmailRefusal({ userId: "u", email: "j.o.h.n.smith@gmail.com" })).toBeNull();
		expect(await signupEmailRefusal({ userId: "u", email: "sam@acme.org" })).toBeNull();
	});

	it("refuses an unverified address", async () => {
		mockFindUnique.mockResolvedValue({ emailVerified: null });
		const res = await signupEmailRefusal({ userId: "u", email: "sam@acme.org" });
		expect(res?.status).toBe(403);
		expect(await errOf(res)).toBe(m.ORGANISATION_EMAIL_UNVERIFIED);
		expect(mockUpdateMany).not.toHaveBeenCalled();
	});

	it("asks Base316 again, and records an address confirmed since sign-in", async () => {
		mockFindUnique.mockResolvedValue({ emailVerified: null });
		mockResolve.mockResolvedValue({ emailVerified: true });
		expect(await signupEmailRefusal({ userId: "u", email: "sam@acme.org" })).toBeNull();
		expect(mockResolve).toHaveBeenCalledWith("tok");
		expect(mockUpdateMany).toHaveBeenCalledWith({ where: { id: "u", emailVerified: null }, data: { emailVerified: expect.any(Date) } });
	});

	it("stays unverified when Base316 cannot answer or there is no session", async () => {
		mockFindUnique.mockResolvedValue({ emailVerified: null });
		mockResolve.mockRejectedValue(new Error("down"));
		expect((await signupEmailRefusal({ userId: "u", email: "sam@acme.org" }))?.status).toBe(403);
		mockSession.mockResolvedValue(null);
		expect((await signupEmailRefusal({ userId: "u", email: "sam@acme.org" }))?.status).toBe(403);
	});
});
