import { getExternalInspectionAdapters } from "./enterprise";
import type {
	InspectionAdapter,
	InspectionTypeDescriptor,
} from "./types";

/**
 * Inspection connector registry.
 *
 * This is the surface a third-party sensitive-data vendor plugs into: register
 * a factory with a type, a descriptor describing its fields and capabilities,
 * and a `create` that returns an adapter. Nothing else in the platform needs
 * to know the vendor exists.
 *
 * `bootstrap.ts` registers what ships. Private adapters come through the
 * neutral `getExternalInspectionAdapters()` hook, so an enterprise build adds
 * one without any `@/ee/**` import appearing here.
 */

export type InspectionAdapterFactory = {
	type: string;
	descriptor: InspectionTypeDescriptor;
	create: (settings: Record<string, unknown>, secret?: string) => InspectionAdapter;
};

const factories = new Map<string, InspectionAdapterFactory>();
let externalLoaded = false;

export function registerInspectionAdapterFactory(
	factory: InspectionAdapterFactory
): void {
	factories.set(factory.type, factory);
}

function ensureExternalLoaded(): void {
	if (externalLoaded) return;
	externalLoaded = true;
	for (const factory of getExternalInspectionAdapters()) {
		if (!factories.has(factory.type)) {
			factories.set(factory.type, factory);
		}
	}
}

export function hasInspectionAdapterFactory(type: string): boolean {
	ensureExternalLoaded();
	return factories.has(type);
}

export function getInspectionAdapterFactory(
	type: string
): InspectionAdapterFactory | undefined {
	ensureExternalLoaded();
	return factories.get(type);
}

export function listInspectionTypeDescriptors(): InspectionTypeDescriptor[] {
	ensureExternalLoaded();
	return Array.from(factories.values()).map((factory) => factory.descriptor);
}

/** Registered factory count, for bootstrap's empty-registry check under HMR. */
export function inspectionFactoryCount(): number {
	return factories.size;
}
