// Points git at the repository's .githooks directory so the pre-push check
// runs. Called from `npm install`; does nothing in CI, in Docker builds or
// outside a git checkout.
const { execSync } = require("child_process");

if (!process.env.CI) {
	try {
		execSync("git rev-parse --is-inside-work-tree", { stdio: "ignore" });
		execSync("git config core.hooksPath .githooks", { stdio: "ignore" });
	} catch {
		// Not a git checkout.
	}
}
