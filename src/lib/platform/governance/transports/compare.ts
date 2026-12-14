// SHIELD: transports — changes not yet transported: what the source
// environment serves that the target does not, artifact by artifact, for the
// create picker. A prompt the target serves at the same version but unpinned
// is listed too ("pin"): transporting it puts the target under transport
// control, so later versions stop reaching it on their own.

import { defaultArtifactIO, servedPrompts, type ArtifactIO } from "./artifacts";
import { sameState } from "./plan";
import { APPROVED_MODELS_KEY, ENFORCEMENT_POLICY_KEY, type ArtifactType } from "./types";

export type PendingChange = {
	artifactType: ArtifactType;
	artifactKey: string;
	sourceVersion: string;
	targetVersion: string;
	/** differs: the source has something the target does not. pin: same version, target unpinned. */
	kind: "differs" | "pin";
};

export type PendingChanges = { changes: PendingChange[]; promptsUnavailable: boolean };

export async function pendingChanges(sourceId: string, targetId: string, io: ArtifactIO = defaultArtifactIO, prompts = servedPrompts): Promise<PendingChanges> {
	const changes: PendingChange[] = [];
	let promptsUnavailable = false;
	try {
		const [source, target] = await Promise.all([prompts(sourceId), prompts(targetId)]);
		source.forEach((s, name) => {
			const t = target.get(name);
			if (!t || t.version !== s.version) changes.push({ artifactType: "prompt", artifactKey: name, sourceVersion: s.version, targetVersion: t?.version ?? "", kind: "differs" });
			else if (!t.pinned) changes.push({ artifactType: "prompt", artifactKey: name, sourceVersion: s.version, targetVersion: t.version, kind: "pin" });
		});
	} catch {
		promptsUnavailable = true;
	}
	for (const [type, key] of [
		["approved_models", APPROVED_MODELS_KEY],
		["enforcement_policy", ENFORCEMENT_POLICY_KEY],
	] as const) {
		const [s, t] = await Promise.all([io.read(type, key, sourceId), io.read(type, key, targetId)]);
		if (s && !sameState(type, s, t)) changes.push({ artifactType: type, artifactKey: key, sourceVersion: "", targetVersion: "", kind: "differs" });
	}
	return { changes, promptsUnavailable };
}
