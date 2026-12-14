import { BuiltinInspectionAdapter } from "./builtin/adapter";
import { BUILTIN_DESCRIPTOR } from "./builtin/descriptor";
import {
	inspectionFactoryCount,
	registerInspectionAdapterFactory,
} from "./registry";

/**
 * Registers the inspection adapters this build ships with.
 *
 * Re-registers when the registry is empty even if this module already ran,
 * matching the memory and datasource bootstraps under hot reload.
 */

let registered = false;

export function ensureInspectionAdaptersRegistered(): void {
	if (registered && inspectionFactoryCount() > 0) return;
	registered = true;

	registerInspectionAdapterFactory({
		type: BUILTIN_DESCRIPTOR.type,
		descriptor: BUILTIN_DESCRIPTOR,
		create: (settings) =>
			new BuiltinInspectionAdapter(settings as { enableRules?: string[] | "all" }),
	});
}
