"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const read = (name) => fs.readFileSync(path.join(root, name), "utf8");
const manifest = JSON.parse(read("manifest.json"));
const pkg = JSON.parse(read("package.json"));
const versions = JSON.parse(read("versions.json"));

assert.equal(manifest.id, "research-agent-reader");
assert.equal(manifest.name, "Research Agent Reader");
assert.match(manifest.id, /^[a-z0-9-]+$/);
assert.equal(manifest.version, pkg.version);
assert.equal(versions[manifest.version], manifest.minAppVersion);
assert.equal(manifest.isDesktopOnly, true);
assert.ok(manifest.description.length <= 250);
assert.ok(manifest.description.endsWith("."));
for (const required of ["README.md", "LICENSE", "SECURITY.md", "manifest.json", "versions.json"]) {
	assert.ok(fs.existsSync(path.join(root, required)), `${required} is required`);
}
const gitignore = read(".gitignore");
assert.match(gitignore, /^main\.js$/m);
assert.match(gitignore, /^data\.json$/m);
const releaseWorkflow = read(".github/workflows/release.yml");
assert.match(releaseWorkflow, /main\.js manifest\.json styles\.css/);
assert.match(releaseWorkflow, /Tag must equal manifest version/);

// Exercise the release gate with a generated asset outside the Git file list
// and a non-ASCII filename in the Git list. All markers are synthetic fixtures.
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "reader-release-audit-"));
fs.mkdirSync(path.join(fixture, "scripts"));
for (const name of ["README.md", "LICENSE", "THIRD_PARTY_NOTICES.md", "SECURITY.md", "manifest.json", "versions.json",
	"package.json", "styles.css", ".gitignore", "scripts/release-audit.mjs"]) fs.copyFileSync(path.join(root, name), path.join(fixture, name));
assert.equal(spawnSync("git", ["init", "--quiet"], { cwd: fixture }).status, 0);
const audit = () => spawnSync(process.execPath, ["scripts/release-audit.mjs"], { cwd: fixture, encoding: "utf8" });
const bundle = path.join(fixture, "main.js");
fs.writeFileSync(bundle, "module.exports = {};");
const clean = audit();
assert.equal(clean.status, 0, clean.stderr);
fs.appendFileSync(bundle, "\n// -----BEGIN TEST " + "PRIVATE KEY-----\n//# sourceMappingURL=main.js.map");
fs.writeFileSync(path.join(fixture, "目录说明.md"), "paper-" + "knowledge-base");
const rejected = audit();
assert.notEqual(rejected.status, 0);
for (const failure of ["Public sources contain no private workspace", "Install assets contain no private key headers", "Install assets omit development source maps"]) {
	assert.ok(rejected.stderr.includes("FAIL  " + failure), rejected.stderr);
}

console.log("AGENT_DASHBOARD_RELEASE_METADATA_TEST_OK");
