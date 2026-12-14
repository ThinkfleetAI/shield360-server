// Build info at ingest (cost of code).
//
// The twin of the collector's build info step
// (src/otel-collector/processor/shield360enrichprocessor/buildinfo.go); keep
// the two tables equal. A resource without service.version or vcs.* gets them
// from pod metadata an upstream k8sattributes processor attached
// (k8s.pod.labels.<key>, k8s.pod.annotations.<key>) or from the container
// image tag. A value the resource already carries is never overwritten.

export const BUILD_ATTRS = {
	serviceVersion: "service.version",
	revision: "vcs.ref.head.revision",
	repositoryUrl: "vcs.repository.url.full",
	refName: "vcs.ref.head.name",
} as const;

const ANNOTATION = "k8s.pod.annotations.";
const LABEL = "k8s.pod.labels.";

const VERSION_SOURCES = [
	`${ANNOTATION}resource.opentelemetry.io/service.version`,
	`${ANNOTATION}shield360.ai/version`,
	`${LABEL}app.kubernetes.io/version`,
];
const REVISION_SOURCES = [
	`${ANNOTATION}resource.opentelemetry.io/vcs.ref.head.revision`,
	`${ANNOTATION}shield360.ai/commit`,
	`${ANNOTATION}org.opencontainers.image.revision`,
	`${LABEL}shield360.ai/commit`,
];
const REPOSITORY_SOURCES = [
	`${ANNOTATION}resource.opentelemetry.io/vcs.repository.url.full`,
	`${ANNOTATION}shield360.ai/repository`,
	`${ANNOTATION}org.opencontainers.image.source`,
];
const REF_SOURCES = [`${ANNOTATION}resource.opentelemetry.io/vcs.ref.head.name`, `${ANNOTATION}shield360.ai/branch`];

const MAX_VALUE = 256;
const REVISION = /^[0-9a-f]{7,64}$/i;
const FULL_SHA = /^[0-9a-f]{40}$/i;
const HOSTNAME = /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/;
const SCP = /^[A-Za-z0-9._-]+@([A-Za-z0-9.-]+):(.+)$/;

/** Trimmed, control characters removed, at most MAX_VALUE code points (never half a character). */
export function cleanText(value: unknown): string {
	if (typeof value !== "string") return "";
	// eslint-disable-next-line no-control-regex
	const v = value.trim().replace(/[\u0000-\u001f\u007f]/g, "");
	const points = Array.from(v);
	return points.length > MAX_VALUE ? points.slice(0, MAX_VALUE).join("") : v;
}

const URL_USERINFO = /^([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^/]*@/;

/**
 * Removes credentials (userinfo), query and fragment from a repository URL a
 * client sent, leaving the rest of it as it came. Used on values this step
 * does not otherwise touch, and on reads.
 */
export function scrubRepositoryUrl(value: string): string {
	const cut = value.search(/[?#]/);
	const v = cut >= 0 ? value.slice(0, cut) : value;
	return v.replace(URL_USERINFO, "$1");
}

export function cleanRevision(value: unknown): string {
	if (typeof value !== "string") return "";
	const v = value.trim();
	return REVISION.test(v) ? v.toLowerCase() : "";
}

/**
 * A repository URL as https://host/owner/repo: credentials, query, fragment,
 * a trailing .git and an ssh port dropped. Anything that is not a remote
 * (a file path, an unknown scheme) gives "".
 */
export function cleanRepositoryUrl(value: unknown): string {
	if (typeof value !== "string") return "";
	const raw = value.trim();
	if (!raw || raw.length > 2048) return "";
	let scheme = "https";
	let host: string;
	let path: string;
	const scp = raw.includes("://") ? null : SCP.exec(raw);
	if (scp) {
		host = scp[1];
		path = scp[2];
	} else {
		let url: URL;
		try {
			url = new URL(raw);
		} catch {
			return "";
		}
		const protocol = url.protocol.replace(/:$/, "").toLowerCase();
		let web = true;
		if (protocol === "http") scheme = "http";
		else if (protocol === "ssh" || protocol === "git" || protocol === "git+ssh") web = false;
		else if (protocol !== "https") return "";
		host = web && url.port ? `${url.hostname}:${url.port}` : url.hostname;
		// A malformed escape (%E0%A4%A) drops the value, as Go's url.Parse does,
		// rather than throwing out of the batch's enrichment.
		try {
			path = decodeURIComponent(url.pathname);
		} catch {
			return "";
		}
	}
	const hostname = host.replace(/:\d+$/, "");
	if (!HOSTNAME.test(hostname) || !hostname.includes(".")) return "";
	path = path.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "").replace(/\/+$/, "");
	if (!path) return "";
	return `${scheme}://${host.toLowerCase()}/${path}`;
}

function first(resource: Record<string, string>, keys: string[], clean: (v: unknown) => string): string {
	for (const key of keys) {
		const out = clean(resource[key]);
		if (out) return out;
	}
	return "";
}

function imageTag(resource: Record<string, string>): string {
	let tag = resource["container.image.tag"];
	if (tag === undefined) {
		const tags = resource["container.image.tags"];
		if (typeof tags === "string") {
			// A map of strings carries an array as JSON or as a comma list.
			try {
				const parsed: unknown = JSON.parse(tags);
				tag = Array.isArray(parsed) && typeof parsed[0] === "string" ? parsed[0] : tags;
			} catch {
				tag = tags.split(",")[0];
			}
		}
	}
	const clean = cleanText(tag);
	return clean.toLowerCase() === "latest" ? "" : clean;
}

/** Fills build attributes on one resource map in place; returns how many it set. */
export function fillBuildInfo(resource: Record<string, string>): number {
	let set = 0;
	const put = (key: string, value: string) => {
		if (!value || resource[key]) return;
		resource[key] = value;
		set += 1;
	};
	// A repository URL the client sent is kept, minus any credentials.
	const sent = resource[BUILD_ATTRS.repositoryUrl];
	if (typeof sent === "string" && sent) {
		const scrubbed = scrubRepositoryUrl(sent);
		if (scrubbed !== sent) resource[BUILD_ATTRS.repositoryUrl] = scrubbed;
	}
	const tag = imageTag(resource);
	put(BUILD_ATTRS.serviceVersion, first(resource, VERSION_SOURCES, cleanText) || tag);
	put(
		BUILD_ATTRS.revision,
		first(resource, REVISION_SOURCES, cleanRevision) || (FULL_SHA.test(tag) ? tag.toLowerCase() : "")
	);
	put(BUILD_ATTRS.repositoryUrl, first(resource, REPOSITORY_SOURCES, cleanRepositoryUrl));
	put(BUILD_ATTRS.refName, first(resource, REF_SOURCES, cleanText));
	return set;
}
