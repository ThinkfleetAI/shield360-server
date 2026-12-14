// SHIELD: external firewalls — just enough XML to read EC2's Query API
// answers (elements and text; no attributes, namespaces or CDATA needed).

export type XmlNode = { name: string; text: string; children: XmlNode[] };

const decode = (s: string) =>
	s
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&amp;/g, "&");

export function parseXml(text: string): XmlNode {
	const root: XmlNode = { name: "#root", text: "", children: [] };
	const stack: XmlNode[] = [root];
	const tag = /<(\/?)([A-Za-z_][\w.:-]*)[^>]*?(\/?)>|<\?[^>]*\?>|<!--[\s\S]*?-->/g;
	let last = 0;
	let match: RegExpExecArray | null;
	while ((match = tag.exec(text))) {
		const top = stack[stack.length - 1];
		const between = text.slice(last, match.index);
		if (between.trim()) top.text += decode(between.trim());
		last = tag.lastIndex;
		if (!match[2]) continue;
		if (match[1]) {
			if (stack.length > 1 && top.name === match[2]) stack.pop();
			continue;
		}
		const node: XmlNode = { name: match[2], text: "", children: [] };
		top.children.push(node);
		if (!match[3]) stack.push(node);
	}
	return root;
}

export const child = (node: XmlNode | undefined, name: string) => node?.children.find((c) => c.name === name);
export const children = (node: XmlNode | undefined, name: string) => node?.children.filter((c) => c.name === name) ?? [];
export const textOf = (node: XmlNode | undefined, name: string) => child(node, name)?.text ?? "";

/** Depth-first search for the first element of a name. */
export function find(node: XmlNode | undefined, name: string): XmlNode | undefined {
	if (!node) return undefined;
	for (const c of node.children) {
		if (c.name === name) return c;
		const deeper = find(c, name);
		if (deeper) return deeper;
	}
	return undefined;
}
