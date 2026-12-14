import type { CloudFirewallConnector } from "./types";

// SHIELD: network layer — which cloud firewall an environment's port rules
// go to. No connector exists yet: until one is attached (an AWS connector,
// in its own PR) every environment resolves to none, and port rules say
// "Needs a cloud firewall connector" and enforce nothing. The resolver is
// replaceable so tests (and the connector, when it lands) can provide one.

type Resolver = (databaseConfigId: string) => Promise<CloudFirewallConnector | null>;

const none: Resolver = async () => null;
let resolver: Resolver = none;

export function cloudFirewallFor(databaseConfigId: string): Promise<CloudFirewallConnector | null> {
	return resolver(databaseConfigId);
}

/** For tests and the connector module: replaces the resolver; null restores "none attached". */
export function setCloudFirewallResolver(next: Resolver | null) {
	resolver = next ?? none;
}
