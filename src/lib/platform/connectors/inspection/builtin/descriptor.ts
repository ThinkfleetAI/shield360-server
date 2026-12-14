import type { InspectionTypeDescriptor } from "../types";
import { BuiltinInspectionAdapter } from "./adapter";

const capabilities = new BuiltinInspectionAdapter().capabilities();

/**
 * The built-in detector as a connector type, so it appears beside vendor
 * options rather than being a hidden special case.
 */
export const BUILTIN_DESCRIPTOR: InspectionTypeDescriptor = {
	type: "builtin-inspection",
	displayName: "Built-in detector",
	description:
		"Checkable patterns — card numbers that pass Luhn, issued national id ranges, keys with a known prefix — run in this deployment. No content is sent anywhere.",
	scope: "project",
	configFields: [
		{
			key: "detectIpAddresses",
			label: "Also detect IP addresses",
			description: "Off by default: version numbers look like addresses, so this flags more than it should. Turn on where addresses count as personal data.",
			kind: "switch",
			group: "settings",
			defaultValue: false,
		},
	],
	capabilities: { ...capabilities },
};
