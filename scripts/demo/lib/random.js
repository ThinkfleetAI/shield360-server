// Deterministic randomness for the demo seeder.
//
// Every run with the same seed produces the same rows (shifted to "now"), so a
// reset is reproducible and a screenshot taken today matches one taken next
// week. Nothing here reads the clock or Math.random.

/** A 32-bit hash of a string, to turn a seed name into a number. */
function hashString(value) {
	let h = 2166136261;
	for (let i = 0; i < value.length; i++) {
		h ^= value.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return h >>> 0;
}

/** mulberry32: small, fast, and good enough for synthetic data. */
function createRng(seed) {
	let state = typeof seed === "number" ? seed >>> 0 : hashString(String(seed));
	const next = () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const rng = {
		next,
		/** Integer in [min, max]. */
		int(min, max) {
			return Math.floor(next() * (max - min + 1)) + min;
		},
		/** Float in [min, max). */
		float(min, max) {
			return next() * (max - min) + min;
		},
		chance(p) {
			return next() < p;
		},
		pick(list) {
			return list[Math.floor(next() * list.length)];
		},
		/** Picks by weight: [[value, weight], ...]. */
		weighted(pairs) {
			const total = pairs.reduce((sum, [, w]) => sum + w, 0);
			let roll = next() * total;
			for (const [value, weight] of pairs) {
				roll -= weight;
				if (roll < 0) return value;
			}
			return pairs[pairs.length - 1][0];
		},
		/** Hex string of `length` characters. */
		hex(length) {
			let out = "";
			while (out.length < length) out += Math.floor(next() * 0x100000000).toString(16).padStart(8, "0");
			return out.slice(0, length);
		},
		/** A child stream, so adding rows to one generator never shifts another's. */
		fork(label) {
			return createRng(hashString(`${state}:${label}`));
		},
	};
	return rng;
}

module.exports = { createRng, hashString };
