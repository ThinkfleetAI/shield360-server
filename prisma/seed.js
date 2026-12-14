const { PrismaClient } = require("@prisma/client");
const { genSaltSync, hashSync } = require("bcrypt-ts");
const { runSeed } = require("./bootstrap-lib");

// No account ships with the install. The first owner is SHIELD360_ADMIN_EMAIL
// and SHIELD360_ADMIN_PASSWORD when set, or else the first account registered
// at /register. See prisma/bootstrap-lib.js.

const prisma = new PrismaClient();

// The same hashing the app uses for passwords (src/lib/user.ts).
function hashPassword(password) {
	return hashSync(password, genSaltSync(10));
}

async function main() {
	console.log("Seeding Start.....");
	await runSeed(prisma, { env: process.env, hashPassword });
	console.log("Seeding End.....");
}

main()
	.then(async () => {
		await prisma.$disconnect();
	})
	.catch(async (e) => {
		console.error("Seeding failed:", e);
		await prisma.$disconnect();
		process.exitCode = 1;
	});
