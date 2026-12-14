// SHIELD: Edge instances page — its tabs, kept in ?tab= (absent: Instances).
// SHIELD: trusted device keys — "devices": the environment's trusted devices.
export const EDGE_PAGE_TABS = ["instances", "install", "tokens", "budget", "firewall", "devices"] as const;
export type EdgePageTab = (typeof EDGE_PAGE_TABS)[number];

export const edgePageTabOf = (raw: string | null | undefined): EdgePageTab =>
	(EDGE_PAGE_TABS as readonly string[]).includes(raw ?? "") ? (raw as EdgePageTab) : "instances";
