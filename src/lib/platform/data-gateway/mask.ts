import type { MaskMethod } from "./types";

// SHIELD: agent data gateway — masking, applied before a value leaves
// Shield360. Each method keeps just enough to be useful to an agent (the
// email's domain, a card's last four, a salary's band) and nothing that
// identifies the person on its own.

const DOT = "•••";

function lastDigits(value: string, count: number): string {
	const digits = value.replace(/\D/g, "");
	return digits.length > count ? digits.slice(-count) : "";
}

/** A number's band: 87,500 → "50k–100k". Bands widen with the value. */
export function bucket(value: number): string {
	if (!Number.isFinite(value)) return DOT;
	const sign = value < 0 ? "-" : "";
	const abs = Math.abs(value);
	const steps = [10, 100, 1_000, 10_000, 50_000, 100_000, 250_000, 500_000, 1_000_000];
	let low = 0;
	for (const step of steps) {
		if (abs < step) return `${sign}${short(low)}–${short(step)}`;
		low = step;
	}
	return `${sign}${short(steps[steps.length - 1])}+`;
}

function short(n: number): string {
	if (n >= 1_000_000) return `${n / 1_000_000}M`;
	if (n >= 1_000) return `${n / 1_000}k`;
	return String(n);
}

export function maskValue(value: unknown, method: MaskMethod): unknown {
	if (value === null || value === undefined || value === "") return value ?? null;
	if (method === "bucket") {
		const n = typeof value === "number" ? value : Number(value);
		return Number.isFinite(n) ? bucket(n) : DOT;
	}
	const text = String(value);
	switch (method) {
		case "email": {
			const at = text.lastIndexOf("@");
			if (at <= 0) return DOT;
			return `${text[0]}${DOT}@${text.slice(at + 1)}`;
		}
		case "phone": {
			const last = lastDigits(text, 4);
			return last ? `${DOT}-${DOT}-${last}` : DOT;
		}
		case "card": {
			const last = lastDigits(text, 4);
			return last ? `****${last}` : "****";
		}
		case "national_id": {
			const last = lastDigits(text, 4);
			return last ? `***-**-${last}` : "***";
		}
		case "name":
			return text
				.split(/\s+/)
				.filter(Boolean)
				.map((part) => `${part[0]}${DOT}`)
				.join(" ");
		default:
			return text.length <= 2 ? DOT : `${text[0]}${DOT}`;
	}
}
