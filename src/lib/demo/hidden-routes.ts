// SHIELD: demo — the pages the public demo leaves out. Each renders a "not part
// of the demo" notice when opened directly (its layout's DemoGate), and its
// sidebar entry is marked hiddenInDemo; this list lets other links to them
// (Home's card links) drop out too. Client-safe.

const DEMO_HIDDEN_ROUTES = [
	"/activity-provenance",
	"/rule-engine",
	"/compliance/legal-holds",
	"/documents",
	"/scanner",
	"/agent-tests",
	"/settings/integrations",
	"/fleet-hub",
	"/settings/team",
	"/settings/billing",
	// SHIELD: the vault — the demo stores no secrets.
	"/vault",
];

/** Whether a link goes to a page the demo leaves out. */
export function isDemoHiddenRoute(href: string): boolean {
	const path = href.split(/[?#]/)[0];
	return DEMO_HIDDEN_ROUTES.some((route) => path === route || path.startsWith(`${route}/`));
}
