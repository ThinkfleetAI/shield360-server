/**
 * The first administrator of an installation that owns its own users.
 *
 * Nothing ships with a known account. The first owner comes from one of two
 * places, whichever happens first:
 *
 *   - SHIELD360_ADMIN_EMAIL and SHIELD360_ADMIN_PASSWORD, read by prisma/seed.js
 *     on start, or
 *   - the first account registered at /register while there are no users.
 *
 * Either way the owner is created by `createBootstrapOwner`, which holds a
 * PostgreSQL advisory lock for the length of its transaction, so two first
 * registrations (or a registration racing the seed) cannot both find an empty
 * users table and both become owner.
 *
 * Shared by prisma/seed.js (plain Node, in the image) and the app (through
 * `@/prisma/bootstrap-lib`), so it is CommonJS and takes the Prisma client
 * it works with.
 */

const {
	readInitDbConfig,
	hasInitDb,
	ensureProjectEnvironment,
	upsertDefaultDatabaseConfig,
	migrateExistingData,
} = require("./seed-lib");

const ADMIN_MIN_PASSWORD_LENGTH = 12;
const ADMIN_MAX_PASSWORD_LENGTH = 128;

/** Any fixed key works, as long as nothing else locks on it. "S360BOOT". */
const BOOTSTRAP_LOCK_KEY = 5_333_360_000_001;

const DEFAULT_ORG_SLUG = "default";
const DEFAULT_PROJECT_SLUG = "default";

/**
 * The bcrypt hash of the password every install used to be seeded with.
 * Kept only to recognise an account still using it and say so on start.
 */
const LEGACY_DEFAULT_EMAIL = "user@shield360.ai";
const LEGACY_DEFAULT_PASSWORD_HASH =
	"$2a$10$TrIkgiKVO9lVU9r3YvNuyOV.zDpd8zpgrpW.gWBsBGwc721n/dvFq";

/**
 * Passwords refused outright, compared case-insensitively. The previous
 * published default comes first; the rest are what people type when a form
 * insists on a value.
 */
const WEAK_PASSWORDS = new Set([
	"shield360user",
	"shield360",
	"shield360admin",
	"shield360password",
	"change_me",
	"changeme",
	"changemenow",
	"password",
	"password1",
	"password12",
	"password123",
	"password1234",
	"passw0rd",
	"administrator",
	"admin",
	"admin123",
	"admin12345",
	"adminadmin",
	"letmein",
	"welcome",
	"welcome123",
	"qwerty",
	"qwertyuiop",
	"qwerty123456",
	"iloveyou",
	"123456789012",
	"1234567890123",
	"111111111111",
	"000000000000",
]);

function normaliseEmail(email) {
	return String(email || "").toLowerCase().trim();
}

/**
 * Whether a password is acceptable for an administrator. Returns an error
 * message, or null when it is.
 */
function adminPasswordProblem(password, email) {
	if (typeof password !== "string" || password.length === 0) {
		return "SHIELD360_ADMIN_PASSWORD is empty.";
	}
	if (password.length < ADMIN_MIN_PASSWORD_LENGTH) {
		return `SHIELD360_ADMIN_PASSWORD must be at least ${ADMIN_MIN_PASSWORD_LENGTH} characters.`;
	}
	if (password.length > ADMIN_MAX_PASSWORD_LENGTH) {
		return `SHIELD360_ADMIN_PASSWORD must be ${ADMIN_MAX_PASSWORD_LENGTH} characters or fewer.`;
	}
	const lower = password.toLowerCase();
	if (WEAK_PASSWORDS.has(lower)) {
		return "SHIELD360_ADMIN_PASSWORD is a well-known password. Choose another.";
	}
	if (/^(.)\1+$/.test(password)) {
		return "SHIELD360_ADMIN_PASSWORD is one character repeated. Choose another.";
	}
	const normalisedEmail = normaliseEmail(email);
	if (normalisedEmail && (lower === normalisedEmail || lower === normalisedEmail.split("@")[0])) {
		return "SHIELD360_ADMIN_PASSWORD must not be the email address.";
	}
	return null;
}

/**
 * The administrator named in the environment, validated.
 *
 * Returns null when neither variable is set. Throws when only one is set, or
 * when either is unusable: an install asked to create an administrator with a
 * weak password should stop and say so rather than start without one.
 */
function readAdminConfig(env = process.env) {
	const email = normaliseEmail(env.SHIELD360_ADMIN_EMAIL);
	const password = env.SHIELD360_ADMIN_PASSWORD || "";

	if (!email && !password) return null;
	if (!email) {
		throw new Error("SHIELD360_ADMIN_PASSWORD is set but SHIELD360_ADMIN_EMAIL is not. Set both, or neither.");
	}
	if (!password) {
		throw new Error("SHIELD360_ADMIN_EMAIL is set but SHIELD360_ADMIN_PASSWORD is not. Set both, or neither.");
	}
	if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
		throw new Error("SHIELD360_ADMIN_EMAIL is not a valid email address.");
	}
	const problem = adminPasswordProblem(password, email);
	if (problem) throw new Error(problem);

	return { email, password };
}

/**
 * The default organisation and project, owned by `userId`, with the
 * installation's ClickHouse attached. Every step is an upsert, so running it
 * again on each start only fills in what is missing.
 */
async function ensureOwnerWorkspace(prisma, userId, env = process.env) {
	const defaultOrg = await prisma.organisation.upsert({
		where: { slug: DEFAULT_ORG_SLUG },
		update: {},
		create: {
			name: "Default Organization",
			slug: DEFAULT_ORG_SLUG,
			createdByUserId: userId,
		},
	});

	await prisma.organisationUser.upsert({
		where: {
			organisationId_userId: { organisationId: defaultOrg.id, userId },
		},
		update: { role: "owner", isCurrent: true },
		create: {
			organisationId: defaultOrg.id,
			userId,
			role: "owner",
			isCurrent: true,
		},
	});

	const defaultProject = await prisma.project.upsert({
		where: {
			organisationId_slug: {
				organisationId: defaultOrg.id,
				slug: DEFAULT_PROJECT_SLUG,
			},
		},
		update: { isDefault: true },
		create: {
			organisationId: defaultOrg.id,
			name: "Default Project",
			slug: DEFAULT_PROJECT_SLUG,
			isDefault: true,
		},
	});

	await prisma.organisationUser.update({
		where: {
			organisationId_userId: { organisationId: defaultOrg.id, userId },
		},
		data: { currentProjectId: defaultProject.id },
	});

	// Fresh and upgraded installs always get a production environment row so
	// connector/environment UIs and bindings have a stable target.
	await ensureProjectEnvironment(prisma, defaultProject.id, "production");

	const initDb = readInitDbConfig(env);
	if (hasInitDb(initDb)) {
		await upsertDefaultDatabaseConfig(prisma, {
			userId,
			projectId: defaultProject.id,
			initDb,
		});
	}

	// Upgrade path: attach orphaned configs and backfill connectors/bindings.
	await migrateExistingData(prisma, defaultOrg.id, defaultProject.id, userId, {
		edition: env.SHIELD360_EDITION,
	});

	return { organisation: defaultOrg, project: defaultProject };
}

/**
 * Creates the installation's first user as owner of the default organisation,
 * if and only if there are no users yet. Returns the user, or null when
 * somebody already exists (the caller decides what that means).
 *
 * The advisory lock is held until the transaction ends, so a second caller
 * waits, then counts the first caller's user and returns null.
 *
 * `passwordHash` is already hashed: the app and the seed hash the same way,
 * and this module stays free of a hashing dependency.
 */
async function createBootstrapOwner(prisma, { email, passwordHash, name }, env = process.env) {
	const normalisedEmail = normaliseEmail(email);

	return withBootstrapLock(prisma, async (tx) => {
		const existingUsers = await tx.user.count();
		if (existingUsers > 0) return null;

		const user = await tx.user.create({
			data: {
				email: normalisedEmail,
				password: passwordHash,
				name: name || null,
				hasCompletedOnboarding: true,
			},
		});

		await ensureOwnerWorkspace(tx, user.id, env);
		return user;
	});
}

/**
 * Runs `fn` while holding the bootstrap lock, inside a transaction, so a
 * registration decides "is this the first user?" and creates its user
 * atomically with respect to every other caller of this lock.
 */
async function withBootstrapLock(prisma, fn) {
	return prisma.$transaction(
		async (tx) => {
			await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(${BOOTSTRAP_LOCK_KEY})`);
			return fn(tx);
		},
		// Creating the owner's workspace attaches the installation's
		// ClickHouse; give it longer than Prisma's five-second default.
		{ timeout: 30_000, maxWait: 30_000 }
	);
}

/**
 * What prisma/seed.js does on every start, with its dependencies passed in.
 *
 *   1. With SHIELD360_ADMIN_EMAIL and SHIELD360_ADMIN_PASSWORD set, create that
 *      user as owner, but only on an installation with no users yet. An
 *      account that already exists is never touched: its password is whatever
 *      it was last changed to, and a restart must not reset it.
 *   2. Keep the default organisation's workspace complete for its owner, which
 *      is how upgraded installs get their connectors and bindings backfilled.
 *   3. With no owner yet and no administrator configured, seed nothing: the
 *      first account registered at /register becomes the owner.
 *
 * Throws, and so fails the start, when the administrator settings are invalid.
 */
async function runSeed(prisma, { env = process.env, hashPassword, log = console.log } = {}) {
	const admin = readAdminConfig(env);

	if (admin) {
		const existing = await prisma.user.findUnique({ where: { email: admin.email } });
		if (existing) {
			log(`Administrator ${admin.email} already exists; its password is left unchanged.`);
		} else {
			const created = await createBootstrapOwner(
				prisma,
				{ email: admin.email, passwordHash: hashPassword(admin.password), name: "Administrator" },
				env
			);
			if (created) {
				log(`Created administrator ${admin.email} as owner of the default organization.`);
			} else {
				log(
					`Users already exist, so SHIELD360_ADMIN_EMAIL (${admin.email}) was not created. ` +
						"Invite it from Settings → Team instead."
				);
			}
		}
	}

	const legacy = await prisma.user.findUnique({ where: { email: LEGACY_DEFAULT_EMAIL } });
	if (usesLegacyDefaultPassword(legacy)) {
		log(
			`WARNING: ${LEGACY_DEFAULT_EMAIL} still has the published default password. ` +
				"Sign in and change it under Settings → Profile, or remove the account."
		);
	}

	const defaultOrg = await prisma.organisation.findUnique({ where: { slug: DEFAULT_ORG_SLUG } });
	if (!defaultOrg) {
		log(
			"No administrator yet. The first account registered at /register becomes the owner; " +
				"or set SHIELD360_ADMIN_EMAIL and SHIELD360_ADMIN_PASSWORD and restart."
		);
		return { owner: null };
	}

	// The organisation's creator may since have been removed; there is then
	// nobody to backfill the workspace for, and nothing to recreate.
	const owner = await prisma.user.findUnique({ where: { id: defaultOrg.createdByUserId } });
	if (!owner) {
		log("The default organization's creator no longer exists; skipping its workspace check.");
		return { owner: null };
	}

	await ensureOwnerWorkspace(prisma, owner.id, env);
	return { owner: owner.id };
}

function usesLegacyDefaultPassword(user) {
	return Boolean(
		user &&
			normaliseEmail(user.email) === LEGACY_DEFAULT_EMAIL &&
			user.password === LEGACY_DEFAULT_PASSWORD_HASH
	);
}

module.exports = {
	ADMIN_MIN_PASSWORD_LENGTH,
	BOOTSTRAP_LOCK_KEY,
	DEFAULT_ORG_SLUG,
	WEAK_PASSWORDS,
	adminPasswordProblem,
	readAdminConfig,
	ensureOwnerWorkspace,
	createBootstrapOwner,
	withBootstrapLock,
	runSeed,
	usesLegacyDefaultPassword,
};
