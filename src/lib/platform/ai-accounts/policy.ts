import { organisationOfConfig } from "@/lib/audit/record";
import { getAiAccountSettings } from "./settings";

// SHIELD: AI account identity — what the device policy tells collectors.
//
// With "Capture AI account emails" on (the default), a collector sends the
// email (or GitHub login) and the platform decides what of it to keep. With it
// off, the collector sends no email at all: only its domain and a keyed hash
// under the environment's fingerprint key, which is enough to classify the
// account and recognise it again, and nothing that names the person.

export async function accountEmailsAllowed(databaseConfigId: string): Promise<boolean> {
	const organisationId = await organisationOfConfig(databaseConfigId).catch(() => undefined);
	if (!organisationId) return false;
	return (await getAiAccountSettings(organisationId)).settings.captureEmails;
}
