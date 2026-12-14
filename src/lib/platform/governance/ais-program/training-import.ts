// SHIELD: NAIC AIS Program — training completions from a learning system's
// CSV export. Pure. The people need not be Shield360 users: a row is a name
// (or an email), an optional email and the day it was completed.
//
// The header row names the columns, in any order and case:
//   name | person | full name | employee | learner
//   email | e-mail | email address
//   completed | completed on | completed_on | completion date | date | completed at
// Days are YYYY-MM-DD (a timestamp's day is taken) or MM/DD/YYYY. A row
// without a person or a valid day is reported back by line, never stored.

import getMessage from "@/constants/messages";
import { cleanText } from "./input";
import { AIS_LIMITS, isDay, personKeyOf } from "./types";

export type CompletionRow = { person: string; email: string; personKey: string; completedOn: string };
export type ImportProblem = { line: number; reason: string };
export type ParsedImport = { rows: CompletionRow[]; problems: ImportProblem[]; duplicatesInFile: number };

/** RFC 4180 records: quoted fields, doubled quotes, commas and newlines inside quotes. */
export function csvRecords(text: string): string[][] {
	const out: string[][] = [];
	let row: string[] = [];
	let field = "";
	let quoted = false;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (quoted) {
			if (ch === '"') {
				if (text[i + 1] === '"') {
					field += '"';
					i++;
				} else quoted = false;
			} else field += ch;
			continue;
		}
		if (ch === '"' && field === "") quoted = true;
		else if (ch === ",") {
			row.push(field);
			field = "";
		} else if (ch === "\n" || ch === "\r") {
			if (ch === "\r" && text[i + 1] === "\n") i++;
			row.push(field);
			out.push(row);
			row = [];
			field = "";
		} else field += ch;
	}
	if (field !== "" || row.length) {
		row.push(field);
		out.push(row);
	}
	return out;
}

const NAME_HEADERS = new Set(["name", "person", "full name", "fullname", "employee", "learner", "employee name"]);
const EMAIL_HEADERS = new Set(["email", "e-mail", "email address", "mail"]);
const DAY_HEADERS = new Set(["completed", "completed on", "completed_on", "completion date", "date", "completed at", "completed_at", "completion_date"]);

const norm = (h: string) => h.replace(/^﻿/, "").trim().toLowerCase().replace(/\s+/g, " ");

/** The day a cell holds, as YYYY-MM-DD; null when it holds none. */
export function completionDay(value: string): string | null {
	const v = value.trim();
	const iso = /^(\d{4}-\d{2}-\d{2})(?:[T ].*)?$/.exec(v);
	if (iso && isDay(iso[1])) return iso[1];
	const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v);
	if (us) {
		const d = `${us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}`;
		return isDay(d) ? d : null;
	}
	return null;
}

export function parseCompletionsCsv(text: string, now: Date = new Date()): [string, null] | [null, ParsedImport] {
	const m = getMessage();
	if (!text.trim()) return [m.AIS_IMPORT_EMPTY, null];
	if (text.length > AIS_LIMITS.importBytes) return [m.AIS_IMPORT_TOO_LARGE(AIS_LIMITS.importBytes / 1_000_000), null];
	const records = csvRecords(text).filter((r) => r.some((c) => c.trim()));
	if (!records.length) return [m.AIS_IMPORT_EMPTY, null];
	const header = records[0].map(norm);
	const nameAt = header.findIndex((h) => NAME_HEADERS.has(h));
	const emailAt = header.findIndex((h) => EMAIL_HEADERS.has(h));
	const dayAt = header.findIndex((h) => DAY_HEADERS.has(h));
	if ((nameAt < 0 && emailAt < 0) || dayAt < 0) return [m.AIS_IMPORT_HEADER, null];
	if (records.length - 1 > AIS_LIMITS.importRows) return [m.AIS_IMPORT_TOO_MANY(AIS_LIMITS.importRows), null];
	const today = now.toISOString().slice(0, 10);
	const rows: CompletionRow[] = [];
	const problems: ImportProblem[] = [];
	const seen = new Set<string>();
	let duplicatesInFile = 0;
	records.slice(1).forEach((record, i) => {
		const line = i + 2;
		const cell = (at: number) => (at >= 0 ? cleanText(record[at] ?? "") : "");
		const person = cell(nameAt).slice(0, AIS_LIMITS.short);
		const email = cell(emailAt).toLowerCase().slice(0, 254);
		const completedOn = completionDay(cell(dayAt));
		if (!person && !email) return problems.push({ line, reason: m.AIS_IMPORT_NO_PERSON });
		if (email && !/^[^\s@]+@[^\s@]+$/.test(email)) return problems.push({ line, reason: m.AIS_IMPORT_BAD_EMAIL });
		if (!completedOn) return problems.push({ line, reason: m.AIS_IMPORT_BAD_DAY });
		if (completedOn > today) return problems.push({ line, reason: m.AIS_IMPORT_FUTURE_DAY });
		const personKey = personKeyOf(person, email);
		const key = `${personKey}|${completedOn}`;
		if (seen.has(key)) {
			duplicatesInFile += 1;
			return;
		}
		seen.add(key);
		rows.push({ person: person || email, email, personKey, completedOn });
	});
	return [null, { rows, problems, duplicatesInFile }];
}
