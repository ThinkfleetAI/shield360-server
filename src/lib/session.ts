import { getServerSession } from "next-auth/next";
import { authOptions } from "@/app/auth";
import asaw from "@/utils/asaw";
import { getUserById } from "./user";
import { User } from "@prisma/client";

export async function getCurrentUser({
	selectPassword,
}: {
	selectPassword?: boolean;
} = {}): Promise<User | null> {
	const [, session] = await asaw(getServerSession(authOptions));

	if (session?.user?.id) {
		const [, user] = await asaw(
			getUserById({ id: session.user.id, selectPassword })
		);

		// SHIELD: auditor access — an Auditor is nobody to a route outside the
		// evidence they may read, or to almost everything once their access
		// has ended (src/lib/auditor/access.ts).
		if (user) {
			const { refuseAuditorRequest } = await import("@/lib/auditor/access");
			if (await refuseAuditorRequest(user.id)) return null;
			// SHIELD: managed services — a provider's staff member is nobody to a
			// route that changes something, hands data out or is about the
			// organisation's people (src/lib/managed/access.ts).
			const { refuseProviderRequest } = await import("@/lib/managed/access");
			if (await refuseProviderRequest(user.id)) return null;
		}

		return user ?? null;
	}

	return null;
}
