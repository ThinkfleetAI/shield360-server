import { isLockfilePath, MAX_LOCKFILE_BYTES, parseLockfile } from "@/lib/security/code/lockfiles";

const names = (path: string, text: string) => parseLockfile(path, text).map((p) => `${p.ecosystem}:${p.name}@${p.version}${p.direct ? "*" : ""}`);

describe("isLockfilePath", () => {
	it("accepts the known lock and manifest files and skips vendored trees", () => {
		for (const p of ["package-lock.json", "web/pnpm-lock.yaml", "yarn.lock", "requirements.txt", "requirements-dev.txt", "poetry.lock", "Pipfile.lock", "go.mod", "Cargo.lock", "Gemfile.lock", "src/App/packages.lock.json", "pom.xml", "gradle.lockfile"]) {
			expect([p, isLockfilePath(p)]).toEqual([p, true]);
		}
		for (const p of ["package.json", "go.sum", "node_modules/x/package-lock.json", "vendor/a/go.mod", "src/main.ts", ".env", "secrets.txt"]) {
			expect([p, isLockfilePath(p)]).toEqual([p, false]);
		}
	});
});

describe("parseLockfile", () => {
	it("reads package-lock v3 with direct dependencies, skipping links and the root", () => {
		const lock = JSON.stringify({
			lockfileVersion: 3,
			packages: {
				"": { name: "app", dependencies: { lodash: "^4" } },
				"node_modules/lodash": { version: "4.17.20" },
				"node_modules/a/node_modules/@scope/b": { version: "1.0.0" },
				"node_modules/local": { link: true, version: "0.0.0" },
				"packages/x": { version: "9.9.9" },
			},
		});
		expect(names("package-lock.json", lock)).toEqual(["npm:lodash@4.17.20*", "npm:@scope/b@1.0.0"]);
	});

	it("reads package-lock v1", () => {
		const lock = JSON.stringify({ lockfileVersion: 1, dependencies: { a: { version: "1.0.0", dependencies: { b: { version: "2.0.0" } } }, d: { version: "3.0.0", dev: true } } });
		expect(names("package-lock.json", lock)).toEqual(["npm:a@1.0.0*", "npm:b@2.0.0", "npm:d@3.0.0"]);
	});

	it("reads pnpm v5, v6 and v9 keys", () => {
		const v6 = "lockfileVersion: '6.0'\n\npackages:\n\n  /lodash@4.17.20:\n    resolution: {integrity: x}\n  /@scope/b@1.0.0(react@18.2.0):\n    dev: false\n";
		const v9 = "lockfileVersion: '9.0'\n\npackages:\n\n  'next@14.2.3':\n    resolution: {}\n  '@types/node@20.1.0':\n    resolution: {}\n\nsnapshots:\n\n  next@14.2.3(react@18.2.0): {}\n";
		const v5 = "lockfileVersion: 5.4\npackages:\n  /lodash/4.17.20:\n    resolution: {}\n";
		expect(names("pnpm-lock.yaml", v6)).toEqual(["npm:lodash@4.17.20", "npm:@scope/b@1.0.0"]);
		expect(names("pnpm-lock.yaml", v9)).toEqual(["npm:next@14.2.3", "npm:@types/node@20.1.0"]);
		expect(names("pnpm-lock.yaml", v5)).toEqual(["npm:lodash@4.17.20"]);
	});

	it("reads yarn classic and Berry, leaving workspaces out", () => {
		const classic = '# yarn lockfile v1\n\nlodash@^4.17.0, lodash@^4.17.20:\n  version "4.17.20"\n  resolved "x"\n\n"@babel/core@^7.0.0":\n  version "7.22.0"\n';
		const berry = '__metadata:\n  version: 6\n\n"lodash@npm:^4.17.20":\n  version: 4.17.20\n\n"app@workspace:.":\n  version: 0.0.0-use.local\n';
		expect(names("yarn.lock", classic)).toEqual(["npm:lodash@4.17.20", "npm:@babel/core@7.22.0"]);
		expect(names("yarn.lock", berry)).toEqual(["npm:lodash@4.17.20"]);
	});

	it("reads pinned requirements only", () => {
		const txt = "# comment\nDjango==4.2.0\nrequests[socks]===2.31.0 ; python_version > '3.8'\nflask>=2\n-r other.txt\n--hash=sha256:x\nnumpy == 1.26.0  # pinned\n";
		expect(names("requirements.txt", txt)).toEqual(["pypi:Django@4.2.0*", "pypi:requests@2.31.0*", "pypi:numpy@1.26.0*"]);
	});

	it("reads poetry.lock, Cargo.lock (registry crates only) and Pipfile.lock", () => {
		expect(names("poetry.lock", '[[package]]\nname = "django"\nversion = "4.2.0"\n\n[package.dependencies]\nasgiref = ">=3"\n\n[[package]]\nname = "asgiref"\nversion = "3.7.2"\n')).toEqual(["pypi:django@4.2.0", "pypi:asgiref@3.7.2"]);
		expect(names("Cargo.lock", '[[package]]\nname = "app"\nversion = "0.1.0"\n\n[[package]]\nname = "serde"\nversion = "1.0.190"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n')).toEqual(["cargo:serde@1.0.190"]);
		expect(names("Pipfile.lock", JSON.stringify({ default: { flask: { version: "==3.0.0" } }, develop: { pytest: { version: "==8.0.0" }, x: { git: "y" } } }))).toEqual(["pypi:flask@3.0.0*", "pypi:pytest@8.0.0"]);
	});

	it("reads go.mod require lines and marks indirect ones", () => {
		const mod = "module example.com/app\n\ngo 1.22\n\nrequire github.com/a/b v1.2.3\n\nrequire (\n\tgolang.org/x/net v0.17.0 // indirect\n\tgithub.com/c/d v0.0.0-20240101000000-abcdef123456\n)\n\nreplace github.com/a/b => ../b\n";
		expect(names("go.mod", mod)).toEqual(["go:github.com/a/b@v1.2.3*", "go:golang.org/x/net@v0.17.0", "go:github.com/c/d@v0.0.0-20240101000000-abcdef123456*"]);
	});

	it("reads Gemfile.lock specs, NuGet locks, pom.xml literals and gradle locks", () => {
		expect(names("Gemfile.lock", "GEM\n  remote: https://rubygems.org/\n  specs:\n    rails (7.1.0)\n      actionpack (= 7.1.0)\n    nokogiri (1.15.4-x86_64-linux)\n\nPLATFORMS\n  ruby\n")).toEqual(["rubygems:rails@7.1.0", "rubygems:nokogiri@1.15.4"]);
		expect(names("packages.lock.json", JSON.stringify({ version: 1, dependencies: { "net8.0": { "Newtonsoft.Json": { type: "Direct", resolved: "13.0.1" }, Lib: { type: "Project" }, "System.Memory": { type: "Transitive", resolved: "4.5.5" } } } }))).toEqual(["nuget:Newtonsoft.Json@13.0.1*", "nuget:System.Memory@4.5.5"]);
		expect(names("pom.xml", "<project><!-- <dependency><groupId>x</groupId><artifactId>y</artifactId><version>1</version></dependency> --><dependencies><dependency><groupId>org.apache.logging.log4j</groupId><artifactId>log4j-core</artifactId><version>2.14.1</version></dependency><dependency><groupId>a</groupId><artifactId>b</artifactId><version>${b.version}</version></dependency></dependencies></project>")).toEqual(["maven:org.apache.logging.log4j:log4j-core@2.14.1*"]);
		expect(names("gradle.lockfile", "# lock\ncom.google.guava:guava:31.1-jre=compileClasspath,runtimeClasspath\nempty=annotationProcessor\n")).toEqual(["maven:com.google.guava:guava@31.1-jre"]);
	});

	it("records the file each package came from and refuses oversized or broken files", () => {
		expect(parseLockfile("svc/requirements.txt", "a==1.0\n")[0]).toMatchObject({ file: "svc/requirements.txt" });
		expect(parseLockfile("package-lock.json", "{not json")).toEqual([]);
		expect(parseLockfile("requirements.txt", "a==1.0\n" + " ".repeat(MAX_LOCKFILE_BYTES))).toEqual([]);
		expect(parseLockfile("README.md", "a==1.0")).toEqual([]);
	});
});
