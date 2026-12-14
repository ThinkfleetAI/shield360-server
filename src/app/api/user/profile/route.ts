import { getCurrentUser } from "@/lib/session";
import { updateUserProfile } from "@/lib/user";
import asaw from "@/utils/asaw";
import { errorResponse } from "@/utils/api-response";
import { validateProfileName } from "@/utils/validation";
import { withDemoReadOnly } from "@/lib/demo/read-only";

function stripPasswordFromUser(user: any) {
	if (!user) return user;

	const { password, ...rest } = user;
	return rest;
}

export async function GET() {
	const user: any = await getCurrentUser();

	if (!user)
		return Response.json("No user loggedin!", {
			status: 401,
		});

	return Response.json(stripPasswordFromUser(user));
}

async function handlePost(request: Request) {
	const formData = await request.json();

	if (formData.name) {
		const nameValidation = validateProfileName(formData.name);
		if (!nameValidation.valid) {
			return Response.json(nameValidation.error, { status: 400 });
		}
	}

	const formObject = {
		currentPassword: formData.currentPassword,
		newPassword: formData.newPassword,
		name: formData.name,
		// "" or null means "follow my browser"; absent means "leave it".
		timezone:
			formData.timezone === undefined
				? undefined
				: formData.timezone === "" || formData.timezone === null
					? null
					: String(formData.timezone),
	};

	const [err, res]: any = await asaw(updateUserProfile(formObject));

	if (err) {
		return errorResponse(err, "Failed to update profile");
	}

	return Response.json(stripPasswordFromUser(res));
}

// SHIELD: demo — refused in the read-only demo organisation (lib/demo/read-only.ts).
export const POST = withDemoReadOnly(handlePost);
