// Where a person's or a computer's details page lives.
//
// SHIELD: workspace isolation — moved out of components/(playground)/collector
// so the workspace guard sees every call site: the pages are Security's, and
// a page of another workspace shows the name without the link.

export type DetailsKind = "person" | "computer";

export function personHref(userName: string) {
	return `/visibility/person?user=${encodeURIComponent(userName)}`;
}

export function computerHref(hostName: string) {
	return `/visibility/computer?host=${encodeURIComponent(hostName)}`;
}

export function detailsHref(kind: DetailsKind, name: string) {
	return kind === "person" ? personHref(name) : computerHref(name);
}
