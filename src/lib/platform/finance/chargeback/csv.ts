// SHIELD: chargeback — CSV in (mapping imports) and out (statements).

/** RFC 4180 rows: quoted fields, doubled quotes, CRLF or LF. A leading byte-order mark is dropped. */
export function parseCsv(text: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let field = "";
	let quoted = false;
	const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
	for (let i = 0; i < src.length; i++) {
		const c = src[i];
		if (quoted) {
			if (c === '"') {
				if (src[i + 1] === '"') {
					field += '"';
					i++;
				} else quoted = false;
			} else field += c;
			continue;
		}
		if (c === '"' && field === "") quoted = true;
		else if (c === ",") {
			row.push(field);
			field = "";
		} else if (c === "\n" || c === "\r") {
			if (c === "\r" && src[i + 1] === "\n") i++;
			row.push(field);
			rows.push(row);
			row = [];
			field = "";
		} else field += c;
	}
	if (field !== "" || row.length) {
		row.push(field);
		rows.push(row);
	}
	return rows;
}

/** One cell, quoted when it must be; a value a spreadsheet would run as a formula gets a leading apostrophe. */
export function csvCell(v: string | number): string {
	const text = String(v);
	const safe = typeof v === "string" && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
	return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function csvOf(rows: (string | number)[][]): string {
	return rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
