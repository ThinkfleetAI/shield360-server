import getMessage from "@/constants/messages";
import { isDetailKind, isDetailTab, isInfraRange, type DetailTab, type DetailTarget, type InfraRange } from "@/lib/infrastructure/shared";

// SHIELD: infrastructure — the query of a detail request, checked. A host or
// node name is up to 253 characters on one line; a pod also needs its
// namespace, a Kubernetes DNS label.

const NAME = /^[^\u0000-\u001f\u007f]{1,253}$/;
const NAMESPACE = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;

export function parseDetailRequest(q: URLSearchParams): { target: DetailTarget; tab: DetailTab; range: InfraRange } | { error: string } {
	const m = getMessage();
	const kind = q.get("kind");
	const name = q.get("name") || "";
	const namespace = q.get("namespace") || "";
	const tab = q.get("tab");
	const range = q.get("range");
	if (!isDetailKind(kind)) return { error: m.INFRA_DETAIL_INVALID_KIND };
	if (!NAME.test(name)) return { error: m.INFRA_DETAIL_INVALID_NAME };
	if (kind === "pod" && !NAMESPACE.test(namespace)) return { error: m.INFRA_DETAIL_INVALID_NAMESPACE };
	return {
		target: { kind, name, ...(kind === "pod" ? { namespace } : {}) },
		tab: isDetailTab(tab) ? tab : "metrics",
		range: isInfraRange(range) ? range : "1h",
	};
}
