import { connectorDescription } from "../descriptions";
import { connectorIconPath } from "../icons";
import { ensureInspectionAdaptersRegistered } from "./bootstrap";
import { listInspectionTypeDescriptors } from "./registry";

/** Inspection connector types this build can serve, for the catalog. */
export function availableInspectionTypeDescriptors() {
	ensureInspectionAdaptersRegistered();
	return listInspectionTypeDescriptors().map((descriptor) => ({
		...descriptor,
		category: "inspection" as const,
		scope: "project" as const,
		declaredSignals: [] as string[],
		description:
			descriptor.description ||
			connectorDescription(descriptor.type, descriptor.displayName),
		icon: descriptor.icon || connectorIconPath(descriptor.type),
	}));
}
