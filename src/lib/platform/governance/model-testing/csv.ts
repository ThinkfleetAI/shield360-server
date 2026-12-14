// SHIELD: model testing — reading a CSV file in the browser. Pure.
//
// The unfair discrimination test and the drift measurement read a file of
// decisions or scores where the person opened it; only what is computed from
// it leaves the browser. Quoted fields, doubled quotes, commas and line breaks
// inside quotes, CRLF and a leading byte-order mark are understood.

export type CsvTable = { headers: string[]; rows: string[][] };

/** Parses CSV text; the first row is the header. Rows longer or shorter than the header are kept as they are. */
export function parseCsv(text: string, maxRows = 1_000_000): CsvTable {
	const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
	const records: string[][] = [];
	let row: string[] = [];
	let field = "";
	let quoted = false;
	let i = 0;
	const endRow = () => {
		row.push(field);
		field = "";
		// A blank line is not a row.
		if (!(row.length === 1 && row[0] === "")) records.push(row);
		row = [];
	};
	while (i < input.length) {
		const c = input[i];
		if (quoted) {
			if (c === '"') {
				if (input[i + 1] === '"') {
					field += '"';
					i += 2;
					continue;
				}
				quoted = false;
				i += 1;
				continue;
			}
			field += c;
			i += 1;
			continue;
		}
		if (c === '"' && field === "") {
			quoted = true;
		} else if (c === ",") {
			row.push(field);
			field = "";
		} else if (c === "\n" || c === "\r") {
			if (c === "\r" && input[i + 1] === "\n") i += 1;
			endRow();
			if (records.length > maxRows) break;
		} else {
			field += c;
		}
		i += 1;
	}
	if (field !== "" || row.length) endRow();
	const [headers = [], ...rows] = records;
	return { headers: headers.map((h) => h.trim()), rows: rows.slice(0, maxRows) };
}

/** The values of one column, by header name; missing cells are "". */
export function column(table: CsvTable, header: string): string[] {
	const index = table.headers.indexOf(header);
	if (index < 0) return [];
	return table.rows.map((r) => (r[index] ?? "").trim());
}
