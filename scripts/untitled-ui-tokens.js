#!/usr/bin/env node
// SHIELD: Untitled UI and the existing Shield360 classes both own the names
// `primary` and `secondary`. In Shield360, `bg-primary` / `text-primary` /
// `border-primary` are the orange brand color (about 500 uses). In Untitled UI
// the same classes mean "page surface", "body text" and "default border".
//
// Rather than rename every Shield360 use, the Untitled components are rewritten
// to name the underlying Untitled token directly:
//
//   bg-primary      -> bg-bg-primary        (--color-bg-primary)
//   text-secondary  -> text-text-secondary  (--color-text-secondary)
//   border-primary  -> border-border-primary
//   ring-secondary  -> ring-border-secondary
//   outline-primary -> outline-border-primary
//
// Run this after every `npx untitledui add …`:
//   npm run ui:untitled-tokens          (rewrite in place)
//   npm run ui:untitled-tokens -- --check   (exit 1 if anything needs rewriting)
//
// A Jest suite runs the check, so a component pulled without the rewrite fails CI.
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");

/** Folders the Untitled UI CLI writes components into (its default layout). */
const UNTITLED_DIRS = [
	"src/components/base",
	"src/components/application",
	"src/components/foundations",
	"src/components/shared-assets",
	"src/components/marketing",
];

/** Utility prefix -> the Untitled color family that holds the real token. */
const FAMILY = {
	bg: "bg",
	text: "text",
	border: "border",
	"border-x": "border",
	"border-y": "border",
	"border-t": "border",
	"border-r": "border",
	"border-b": "border",
	"border-l": "border",
	"border-s": "border",
	"border-e": "border",
	divide: "border",
	ring: "border",
	"inset-ring": "border",
	outline: "border",
};

const PREFIXES = Object.keys(FAMILY)
	.sort((a, b) => b.length - a.length)
	.join("|");

// A class token boundary on both sides: start, whitespace, quote, backtick,
// or the `:` that ends a variant (`hover:`, `dark:`). Opacity modifiers and the
// v4 important suffix (`!`) may follow.
const PATTERN = new RegExp(
	`(^|[\\s"'\`:])(!?)(${PREFIXES})-(primary|secondary)(?=$|[\\s"'\`/!])`,
	"gm",
);

function rewrite(source) {
	let count = 0;
	const out = source.replace(PATTERN, (_m, lead, bang, prefix, name) => {
		count += 1;
		return `${lead}${bang}${prefix}-${FAMILY[prefix]}-${name}`;
	});
	return { out, count };
}

function listFiles(dir) {
	const abs = path.join(ROOT, dir);
	if (!fs.existsSync(abs)) return [];
	const found = [];
	for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
		const rel = path.join(dir, entry.name);
		if (entry.isDirectory()) found.push(...listFiles(rel));
		else if (/\.(tsx?|jsx?)$/.test(entry.name)) found.push(rel);
	}
	return found;
}

function untitledFiles() {
	return UNTITLED_DIRS.flatMap(listFiles);
}

/** Files that still use a colliding token, with the number of hits. */
function findCollisions() {
	return untitledFiles()
		.map((file) => ({ file, count: rewrite(fs.readFileSync(path.join(ROOT, file), "utf8")).count }))
		.filter((hit) => hit.count > 0);
}

function main() {
	const check = process.argv.includes("--check");
	const hits = findCollisions();
	if (check) {
		for (const hit of hits) process.stderr.write(`${hit.file}: ${hit.count} colliding class(es)\n`);
		if (hits.length) {
			process.stderr.write("Run `npm run ui:untitled-tokens` to rewrite them.\n");
			process.exit(1);
		}
		return;
	}
	for (const hit of hits) {
		const abs = path.join(ROOT, hit.file);
		fs.writeFileSync(abs, rewrite(fs.readFileSync(abs, "utf8")).out);
		process.stdout.write(`${hit.file}: rewrote ${hit.count}\n`);
	}
	if (!hits.length) process.stdout.write("Untitled UI components already use non-colliding tokens.\n");
}

module.exports = { rewrite, findCollisions, untitledFiles, UNTITLED_DIRS };

if (require.main === module) main();
