import { getServerSession } from "next-auth/next";
import { authOptions } from "@/app/auth";

/** The Base316 user id on the signed-in person's session, when they signed in through Base316. */
export async function currentBase316UserId(): Promise<string | null> {
	try {
		const session = (await getServerSession(authOptions)) as { base316UserId?: unknown } | null;
		const id = session?.base316UserId;
		return typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : null;
	} catch {
		return null;
	}
}
