/**
 * @jest-environment node
 *
 * SHIELD: network events — Edge's intrusion detection (ids.alert, ids.flow),
 * DNS filter (dns.block, dns.query) and network firewall (netfw.flow,
 * netfw.log) events as event families: the filters, the fields a row and its
 * panel show, and the masking of addresses for viewers who may not see them.
 */

import { withoutClientIpFilter, withoutClientIps } from "@/lib/security/runtime-events/client-ip";
import {
	buildWafQueries,
	EDGE_CATEGORIES,
	EDGE_FLOW_RULES,
	EDGE_RULES,
	EDGE_RULES_OF,
	edgeCategoryOf,
	parseRuntimeFilters,
	toWafRow,
	type RuntimeEventsAnswer,
} from "@/lib/security/runtime-events/shared";
import getMessage from "@/constants/messages";

const day = { start: new Date("2026-11-24T12:00:00.000Z"), end: new Date("2026-11-25T12:00:00.000Z") };

describe("network event families", () => {
	it("groups every network rule Edge raises under its family", () => {
		expect(EDGE_CATEGORIES).toEqual(expect.arrayContaining(["ids", "dns", "netfw"]));
		expect(EDGE_RULES_OF.ids).toEqual(["ids.alert", "ids.flow"]);
		expect(EDGE_RULES_OF.dns).toEqual(["dns.block", "dns.query"]);
		expect(EDGE_RULES_OF.netfw).toEqual(["netfw.flow", "netfw.log"]);
		for (const rule of [...EDGE_RULES_OF.ids, ...EDGE_RULES_OF.dns, ...EDGE_RULES_OF.netfw]) expect(edgeCategoryOf(rule)).toBe(rule.split(".")[0]);
	});

	it("has a label for each family and rule", () => {
		const m = getMessage();
		for (const c of ["ids", "dns", "netfw"]) {
			expect(m.EDGE_REPORT_CATEGORY_LABELS[c]).toBeTruthy();
			expect(m.SCC_CATEGORY_LABELS[c]).toBeTruthy();
		}
		for (const rule of [...EDGE_RULES_OF.ids, ...EDGE_RULES_OF.dns, ...EDGE_RULES_OF.netfw]) {
			expect(m.EDGE_REPORT_RULE_LABELS[rule]).toBeTruthy();
			expect(m.EDGE_REPORT_RULE_ADVICE[rule]).toBeTruthy();
		}
	});

	it("keeps sampled traffic records out of the default list, and lists them when their family is picked", () => {
		expect(EDGE_FLOW_RULES).toEqual(["ids.flow", "dns.query", "netfw.flow"]);
		for (const r of EDGE_FLOW_RULES) expect(EDGE_RULES).not.toContain(r);
		expect(EDGE_RULES).toEqual(expect.arrayContaining(["ids.alert", "dns.block", "netfw.log", "waf.blocked"]));
		expect(buildWafQueries("otel_traces", day, {}, 50).list.params.rules).toEqual(EDGE_RULES);
		expect(buildWafQueries("otel_traces", day, { category: "ids" }, 50).list.params.rules).toEqual(["ids.alert", "ids.flow"]);
		expect(buildWafQueries("otel_traces", day, { category: "dns" }, 50).list.params.rules).toEqual(["dns.block", "dns.query"]);
		expect(buildWafQueries("otel_traces", day, { category: "netfw" }, 50).list.params.rules).toEqual(["netfw.flow", "netfw.log"]);
	});
});

describe("name and inside filters", () => {
	it("parses only well-formed values", () => {
		const f = parseRuntimeFilters(new URLSearchParams({ category: "dns", name: "Bad.Example.COM", inside: "10.0.0.12" }));
		expect(f).toMatchObject({ category: "dns", name: "bad.example.com", inside: "10.0.0.12" });
		const bad = parseRuntimeFilters(new URLSearchParams({ name: "x' OR 1=1 --", inside: "10.0.0.0/8; DROP" }));
		expect(bad.name).toBeUndefined();
		expect(bad.inside).toBeUndefined();
	});

	it("binds them: the name against DNS and IDS names, the inside address against both inside fields", () => {
		const q = buildWafQueries("otel_traces", day, { category: "ids", name: "evil.example", inside: "10.0.0.12" }, 50);
		expect(q.list.params).toMatchObject({ name: "evil.example", inside: "10.0.0.12" });
		expect(q.list.sql).toContain("lower(ev_attrs['shield360.edge.dns.name'])");
		expect(q.list.sql).toContain("lower(ev_attrs['shield360.edge.ids.tls.sni'])");
		expect(q.list.sql).toContain("{name:String}");
		expect(q.list.sql).toContain("ev_attrs['shield360.edge.ids.inside.address'] = {inside:String} OR ev_attrs['shield360.edge.dns.client.address'] = {inside:String}");
		expect(q.list.sql).not.toContain("evil.example");
		expect(q.list.sql).not.toContain("10.0.0.12");
	});

	it("selects the network fields, never an HTTP path", () => {
		const q = buildWafQueries("otel_traces", day, { category: "ids" }, 50);
		for (const col of ["ids_signature", "ids_severity", "net_direction", "inside_address", "dns_name", "dns_list", "netfw_rule"]) expect(q.list.sql).toContain(`AS ${col}`);
		expect(q.list.sql).not.toContain("shield360.edge.ids.http.path");
	});
});

describe("rows", () => {
	it("an IDS alert carries its signature, severity and direction", () => {
		const r = toWafRow({
			edge_rule: "ids.alert",
			decision: "monitored",
			ids_sid: "2027865",
			ids_signature: "ET POLICY curl User-Agent Outbound",
			ids_category: "Attempted Information Leak",
			ids_severity: "2",
			net_direction: "outbound",
			inside_address: "10.0.0.12",
			inside_port: "51544",
			outside_port: "443",
			net_protocol: "tls",
			peer_name: "evil.example",
			client_network: "203.0.113.0/24",
		});
		expect(r).toMatchObject({
			category: "ids",
			idsSid: "2027865",
			idsSignature: "ET POLICY curl User-Agent Outbound",
			idsSeverity: 2,
			direction: "outbound",
			insideAddress: "10.0.0.12",
			insidePort: 51544,
			outsidePort: 443,
			protocol: "tls",
			peerName: "evil.example",
		});
	});

	it("a DNS block carries its name, list and decision", () => {
		const r = toWafRow({ edge_rule: "dns.block", decision: "blocked", dns_name: "malware.example", dns_type: "A", dns_list: "urlhaus", dns_via: "cname", dns_transport: "udp", inside_address: "10.0.0.7" });
		expect(r).toMatchObject({ category: "dns", decision: "blocked", dnsName: "malware.example", dnsType: "A", dnsList: "urlhaus", dnsVia: "cname", dnsTransport: "udp", insideAddress: "10.0.0.7" });
	});

	it("a request event leaves the network fields empty", () => {
		const r = toWafRow({ edge_rule: "waf.blocked" });
		expect(r).toMatchObject({ idsSignature: "", idsSeverity: 0, dnsName: "", insideAddress: "", netfwRule: "" });
	});
});

describe("masking", () => {
	const answer = (rows: Record<string, unknown>[]): RuntimeEventsAnswer => ({ source: "waf", rows: rows.map(toWafRow), series: [], summary: { total: rows.length, byKey: [], top: [] }, stepSeconds: 60 });

	it("shows an inside address as its network to viewers who may not see addresses", () => {
		const out = withoutClientIps(answer([{ edge_rule: "dns.block", inside_address: "10.0.0.7" }, { edge_rule: "ids.alert", inside_address: "2001:db8:1:2::5", client_ip: "203.0.113.9", client_network: "203.0.113.0/24" }]));
		if (out.source !== "waf") throw new Error("waf");
		expect(out.rows[0].insideAddress).toBe("10.0.0.0/24");
		expect(out.rows[1]).toMatchObject({ insideAddress: "2001:db8:1::/48", clientIp: "", clientNetwork: "203.0.113.0/24" });
		expect(JSON.stringify(out)).not.toMatch(/10\.0\.0\.7|203\.0\.113\.9|2001:db8:1:2::5/);
	});

	it("drops the inside address filter for them, so a result cannot confirm an address", () => {
		expect(withoutClientIpFilter({ category: "dns", inside: "10.0.0.7", name: "a.example" })).toEqual({ category: "dns", name: "a.example" });
		expect(withoutClientIpFilter({ client: "203.0.113.9", inside: "10.0.0.7" })).toEqual({});
		expect(withoutClientIpFilter({ client: "203.0.113.0/24" })).toEqual({ client: "203.0.113.0/24" });
	});
});
