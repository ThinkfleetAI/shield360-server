import { ensureConnectorsRegistered } from "./bootstrap";
import { availableSourceTypeDescriptors } from "@/lib/telemetry-source-crud";
import { availableMemoryTypeDescriptors } from "./memory/crud";
import { availableScannerTypeDescriptors } from "./scanner/crud";
import { availableInspectionTypeDescriptors } from "./inspection/crud";
import { availableDocumentTypeDescriptors } from "./documents/descriptors";
import { availableIdentityTypeDescriptors } from "./identity/descriptors";
import { availableSpendTypeDescriptors } from "./spend/descriptors";
// SHIELD: cost per end customer — billing connectors (Base316).
import { availableBillingTypeDescriptors } from "./billing/descriptors";
// SHIELD: org-wide email scanning for phishing, BEC and social engineering.
import { availableEmailSecurityTypeDescriptors } from "./email-security/descriptors";
import { isVisibleConnectorType } from "@/lib/platform/connectors/visible-types";
import { connectorIconPath } from "./icons";
import { connectorSetupGuide } from "./setup-guides";

/** Full type descriptors for every connector category this build can serve. */
export function availableConnectorTypeDescriptors() {
	ensureConnectorsRegistered();
	return [
		...availableSourceTypeDescriptors().map((descriptor) => ({
			...descriptor,
			icon: descriptor.icon || connectorIconPath(descriptor.type),
			category: "datasource" as const,
			scope: "project" as const,
		})),
		...availableMemoryTypeDescriptors(),
		...availableScannerTypeDescriptors(),
		...availableInspectionTypeDescriptors(),
		...availableDocumentTypeDescriptors(),
		...availableIdentityTypeDescriptors(),
		...availableSpendTypeDescriptors(),
		...availableBillingTypeDescriptors(),
		...availableEmailSecurityTypeDescriptors(),
	]
		.filter((descriptor) => isVisibleConnectorType(descriptor.type))
		.map((descriptor) => ({ ...descriptor, setupGuide: connectorSetupGuide(descriptor.type) }));
}
