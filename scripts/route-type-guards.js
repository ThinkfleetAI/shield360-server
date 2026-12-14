#!/usr/bin/env node
// SHIELD: Next.js 15 route and page type guards, without a full `next build`.
//
// `next build` writes one "type guard" file per app route, page and layout
// into .next/types/app/ and type-checks them: a route may export only HTTP
// handlers and route config, a dynamic route's second argument must be
// `{ params: Promise<...> }`, a page's props must take params as a promise.
// `next typegen` does not write these files (its validator.ts accepts a
// handler whose context is merely compatible), so `tsc --noEmit` passed while
// `next build` failed (2026-11-25: report center routes typed
// `params?: Record | Promise<Record>`).
//
// This writes the same files, from Next's own template, so the type check in
// scripts/verify.js (tsconfig includes .next/types/**) checks what the build
// checks, in seconds. The template is read out of the installed Next.js; if
// an upgrade moves it, this fails loudly rather than checking nothing.
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const appDir = path.join(root, "src", "app");
const typesDir = path.join(root, ".next", "types", "app");
const pageExtensions = ["tsx", "ts", "jsx", "js"];
const pageExtensionsRegex = new RegExp(`\\.(${pageExtensions.join("|")})$`);

function loadTemplate() {
	const pluginFile = require.resolve("next/dist/build/webpack/plugins/next-types-plugin/index.js", { paths: [root] });
	const source = fs.readFileSync(pluginFile, "utf8");
	const match = source.match(/function createTypeGuardFile\(fullPath, relativePath, options\) \{[\s\S]*?\n\}\n(?=async function collectNamedSlots)/);
	if (!match) {
		throw new Error(`route-type-guards: createTypeGuardFile not found in ${pluginFile}; update this script for the installed Next.js`);
	}
	const _http = require(require.resolve("next/dist/server/web/http", { paths: [root] }));
	// eslint-disable-next-line no-new-func
	return new Function("_http", `${match[0]}\nreturn createTypeGuardFile;`)(_http);
}

function walk(dir, out = []) {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) walk(full, out);
		else out.push(full);
	}
	return out;
}

function namedSlots(file) {
	const dir = path.dirname(file);
	return fs
		.readdirSync(dir, { withFileTypes: true })
		.filter((d) => d.isDirectory() && d.name.startsWith("@") && d.name !== "@children")
		.map((d) => d.name.slice(1));
}

function main() {
	const createTypeGuardFile = loadTemplate();
	fs.rmSync(typesDir, { recursive: true, force: true });
	let count = 0;
	for (const file of walk(appDir)) {
		if (!pageExtensionsRegex.test(file)) continue;
		// Next skips private folders (`_name`) the same way.
		if (/(?:\/[^/]+)*\/_.*$/.test(file.replace(appDir, ""))) continue;
		const isLayout = /[/\\]layout\.[^./\\]+$/.test(file);
		const isPage = !isLayout && /[/\\]page\.[^.]+$/.test(file);
		const isRoute = !isPage && /[/\\]route\.[^.]+$/.test(file);
		if (!isLayout && !isPage && !isRoute) continue;
		const relativeToApp = path.relative(appDir, file);
		const typePath = path.join(typesDir, relativeToApp.replace(pageExtensionsRegex, ".ts"));
		const importPath = path.relative(path.dirname(typePath), file).replace(pageExtensionsRegex, "").split(path.sep).join("/");
		const options = isLayout ? { type: "layout", slots: namedSlots(file) } : { type: isPage ? "page" : "route" };
		fs.mkdirSync(path.dirname(typePath), { recursive: true });
		fs.writeFileSync(typePath, createTypeGuardFile(file, importPath, options));
		count += 1;
	}
	process.stdout.write(`Wrote ${count} route/page/layout type guards to .next/types/app\n`);
}

main();
