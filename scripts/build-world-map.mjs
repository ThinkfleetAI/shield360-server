#!/usr/bin/env node
// SHIELD: attack map — builds src/lib/security/attack-map/world.ts, the
// country outlines the Security → Live attack map draws, from world-atlas'
// countries-110m.json (Natural Earth 1:110m, public domain; world-atlas is
// ISC). Run by hand when the outlines need to change:
//
//   node scripts/build-world-map.mjs path/to/countries-110m.json
//
// It decodes the TopoJSON, projects it with Natural Earth I into a 1000-wide
// box, keys each country by its ISO 3166-1 alpha-2 code (the code Edge
// records in shield360.edge.geo.country) and adds the centroid of its
// largest polygon, where attack arcs start. Antarctica is left out.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const [input] = process.argv.slice(2);
if (!input) {
	console.error("usage: node scripts/build-world-map.mjs countries-110m.json");
	process.exit(1);
}
const topo = JSON.parse(readFileSync(input, "utf8"));
const OUT = join(dirname(fileURLToPath(import.meta.url)), "../src/lib/security/attack-map/world.ts");

// Natural Earth names that ICU names differently, or that have no alpha-2 of their own.
const NAME_FIXES = {
	"W. Sahara": "EH",
	"Dem. Rep. Congo": "CD",
	Congo: "CG",
	"Dominican Rep.": "DO",
	"Falkland Is.": "FK",
	"Fr. S. Antarctic Lands": "TF",
	"Central African Rep.": "CF",
	"Eq. Guinea": "GQ",
	eSwatini: "SZ",
	"Solomon Is.": "SB",
	"Bosnia and Herz.": "BA",
	Macedonia: "MK",
	"N. Cyprus": "",
	Somaliland: "",
	Kosovo: "XK",
	"S. Sudan": "SS",
	"Côte d'Ivoire": "CI",
	"Timor-Leste": "TL",
	"United States of America": "US",
	"Puerto Rico": "PR",
	Palestine: "PS",
	Taiwan: "TW",
	"North Korea": "KP",
	"South Korea": "KR",
	Russia: "RU",
	Myanmar: "MM",
	Czechia: "CZ",
	"Vanuatu": "VU",
	"New Caledonia": "NC",
	Greenland: "GL",
	Brunei: "BN",
	Laos: "LA",
	Vietnam: "VN",
	Syria: "SY",
	Iran: "IR",
	Moldova: "MD",
	Tanzania: "TZ",
	Bolivia: "BO",
	Venezuela: "VE",
	Gambia: "GM",
	Bahamas: "BS",
	"Trinidad and Tobago": "TT",
	"Guinea-Bissau": "GW",
	Turkey: "TR",
	Antarctica: null,
};

const display = new Intl.DisplayNames(["en"], { type: "region" });
// Codes ICU still names that are withdrawn or not countries (East Germany as
// "Germany", Serbia and Montenegro as "Serbia"...): never a match.
const NOT_COUNTRIES = new Set(["AC", "BU", "CP", "CS", "DD", "DG", "EA", "EU", "EZ", "FX", "IC", "NT", "QO", "SU", "TA", "TP", "UK", "UN", "XA", "XB", "YU", "ZR"]);
const byName = new Map();
for (let a = 65; a <= 90; a++)
	for (let b = 65; b <= 90; b++) {
		const code = String.fromCharCode(a, b);
		let name;
		try {
			name = display.of(code);
		} catch {
			continue;
		}
		// First code wins: assigned codes (FR, GB) sort before reserved ones (FX, UK).
		if (name && name !== code && !NOT_COUNTRIES.has(code) && !byName.has(name.toLowerCase())) byName.set(name.toLowerCase(), code);
	}

// ---- TopoJSON decode (quantized, delta-encoded arcs)
const [sx, sy] = topo.transform.scale;
const [tx, ty] = topo.transform.translate;
const arcs = topo.arcs.map((arc) => {
	let x = 0;
	let y = 0;
	return arc.map(([dx, dy]) => {
		x += dx;
		y += dy;
		return [x * sx + tx, y * sy + ty];
	});
});
const arcPoints = (i) => (i >= 0 ? arcs[i] : arcs[~i].slice().reverse());
const ring = (ids) => {
	const out = [];
	ids.forEach((id, k) => {
		const pts = arcPoints(id);
		out.push(...(k === 0 ? pts : pts.slice(1)));
	});
	// A ring that crosses the antimeridian (Russia, Fiji) jumps from 180 to
	// -180: unwrap it to one side and squash what lies beyond onto the edge.
	if (out.some((p, i) => i > 0 && Math.abs(p[0] - out[i - 1][0]) > 180)) {
		const east = out.filter((p) => p[0] > 0).length >= out.length / 2;
		return out.map(([lon, lat]) => [east ? Math.min(180, lon < 0 ? lon + 360 : lon) : Math.max(-180, lon > 0 ? lon - 360 : lon), lat]);
	}
	return out;
};

// ---- Natural Earth I projection into a 1000 x ~520 box
const W = 1000;
const naturalEarth = (lon, lat) => {
	const l = (lon * Math.PI) / 180;
	const p = (lat * Math.PI) / 180;
	const p2 = p * p;
	const p4 = p2 * p2;
	const x = l * (0.8707 - 0.131979 * p2 + p4 * (-0.013791 + p4 * (0.003971 * p2 - 0.001529 * p4)));
	const y = p * (1.007226 + p2 * (0.015085 + p4 * (-0.044475 + 0.028874 * p2 - 0.005916 * p4)));
	return [x, y];
};
const [maxX] = naturalEarth(180, 0);
const [, maxY] = naturalEarth(0, 84);
const [, minY] = naturalEarth(0, -58);
const k = W / (2 * maxX);
const H = Math.round((maxY - minY) * k);
const project = ([lon, lat]) => {
	const [x, y] = naturalEarth(lon, Math.max(-58, Math.min(84, lat)));
	return [(x + maxX) * k, (maxY - y) * k];
};
const r1 = (v) => Math.round(v * 10) / 10;

const area = (pts) => {
	let s = 0;
	for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) s += (pts[j][0] - pts[i][0]) * (pts[j][1] + pts[i][1]);
	return s / 2;
};
const centroid = (pts) => {
	let a = 0;
	let cx = 0;
	let cy = 0;
	for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
		const f = pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
		a += f;
		cx += (pts[j][0] + pts[i][0]) * f;
		cy += (pts[j][1] + pts[i][1]) * f;
	}
	return a ? [cx / (3 * a), cy / (3 * a)] : pts[0];
};

const countries = [];
const unmatched = [];
for (const g of topo.objects.countries.geometries) {
	const name = g.properties?.name ?? "";
	let code = Object.prototype.hasOwnProperty.call(NAME_FIXES, name) ? NAME_FIXES[name] : byName.get(name.toLowerCase());
	if (code === null) continue; // Antarctica
	if (code === undefined) {
		unmatched.push(name);
		code = "";
	}
	const polys = g.type === "Polygon" ? [g.arcs] : g.type === "MultiPolygon" ? g.arcs : [];
	let d = "";
	let best = null;
	for (const poly of polys) {
		poly.forEach((ids, ri) => {
			const pts = ring(ids).map(project);
			// Simplify: drop points closer than 0.4 units to the last kept one.
			const kept = [];
			for (const p of pts) {
				const last = kept[kept.length - 1];
				if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= 0.4) kept.push(p);
			}
			if (kept.length < 3) return;
			d += `M${kept.map((p) => `${r1(p[0])} ${r1(p[1])}`).join("L")}Z`;
			if (ri === 0) {
				const a = Math.abs(area(kept));
				if (!best || a > best.a) best = { a, c: centroid(kept) };
			}
		});
	}
	if (!d) continue;
	countries.push({ code, name, d, c: best ? [r1(best.c[0]), r1(best.c[1])] : [0, 0] });
}
if (unmatched.length) {
	console.error(`No alpha-2 code for: ${unmatched.join(", ")} — add them to NAME_FIXES.`);
	process.exit(1);
}
countries.sort((a, b) => a.name.localeCompare(b.name));

// Places too small for the 1:110m outlines, as a point each (lat, lon), so
// their arcs still start in the right place.
const SMALL = {
	SG: [1.35, 103.82], HK: [22.32, 114.17], MO: [22.2, 113.55], BH: [26.07, 50.55], MT: [35.9, 14.45], LU: [49.8, 6.13],
	MU: [-20.2, 57.5], MV: [3.2, 73.22], AD: [42.55, 1.6], MC: [43.74, 7.42], LI: [47.16, 9.55], SM: [43.94, 12.46],
	VA: [41.9, 12.45], BB: [13.19, -59.54], AG: [17.06, -61.8], DM: [15.41, -61.37], GD: [12.11, -61.68], KN: [17.36, -62.78],
	LC: [13.91, -60.98], VC: [13.25, -61.2], SC: [-4.68, 55.49], KM: [-11.88, 43.87], CV: [16, -24.01], ST: [0.19, 6.61],
	TO: [-21.18, -175.2], WS: [-13.76, -172.1], KI: [1.87, -157.36], FM: [6.92, 158.18], MH: [7.13, 171.18], PW: [7.51, 134.58],
	NR: [-0.52, 166.93], TV: [-7.11, 177.65], GI: [36.14, -5.35], JE: [49.21, -2.13], GG: [49.45, -2.58], IM: [54.24, -4.55],
	AX: [60.18, 19.92], FO: [61.89, -6.91], BM: [32.32, -64.76], KY: [19.31, -81.25], VG: [18.42, -64.64], VI: [18.34, -64.9],
	AW: [12.52, -69.97], CW: [12.17, -68.98], SX: [18.04, -63.05], GU: [13.44, 144.79], MP: [15.1, 145.67], AS: [-14.27, -170.13],
	RE: [-21.12, 55.54], GP: [16.27, -61.55], MQ: [14.64, -61.02], YT: [-12.83, 45.17], PF: [-17.68, -149.41], BN: [4.54, 114.73],
};
const points = Object.fromEntries(Object.entries(SMALL).map(([code, [lat, lon]]) => [code, project([lon, lat]).map(r1)]));

const body = `// SHIELD: attack map — GENERATED by scripts/build-world-map.mjs from
// world-atlas countries-110m.json (Natural Earth 1:110m, public domain). Do not
// edit by hand. Natural Earth I projection; \`c\` is where a country's arcs start.

/** The map's drawing box. */
export const WORLD_VIEWBOX = { width: ${W}, height: ${H} } as const;

/** One country: ISO 3166-1 alpha-2 code ("" when it has none), its outline and its centroid. */
export type WorldCountry = { code: string; name: string; d: string; c: readonly [number, number] };

export const WORLD_COUNTRIES: readonly WorldCountry[] = ${JSON.stringify(countries)};

/** Places too small to outline, as the point their arcs start from. */
export const WORLD_POINTS: Readonly<Record<string, readonly [number, number]>> = ${JSON.stringify(points)};
`;
writeFileSync(OUT, body);
console.log(`wrote ${countries.length} countries, ${Math.round(body.length / 1024)} KB, viewBox ${W}x${H}`);
