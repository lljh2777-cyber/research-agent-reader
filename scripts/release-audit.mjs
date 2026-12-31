import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(scriptDir, "..");
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");
const json = (relativePath) => JSON.parse(read(relativePath));

const publicTextExtensions = new Set([
	".css", ".js", ".cjs", ".json", ".md", ".mjs", ".ts", ".yaml", ".yml",
]);
const publicTextNames = new Set([
	".editorconfig", ".gitattributes", ".gitignore", "LICENSE",
]);
const privateMarkers = ["Thomas" + " Wade", "THOMAS" + "~1", "paper-" + "knowledge-base"];
function hasPrivateMarker(text) {
	const lower = text.toLowerCase();
	return privateMarkers.some(marker => lower.includes(marker.toLowerCase()));
}

// Git uses NUL separators, even for paths containing tabs or newlines. Decode UTF-8
// through the stream so a character split across OS reads stays intact.
async function* gitPaths(launch, options) {
	const child = launch("git", ["ls-files", "-z", ...options], {
		cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
	});
	const closed = new Promise(resolve => {
		child.once("error", () => resolve(-1));
		child.once("close", resolve);
	});
	let tail = "";
	for await (const chunk of child.stdout.setEncoding("utf8")) {
		const paths = (tail + chunk).split("\0");
		tail = paths.pop();
		for (const name of paths) if (name) yield name;
	}
	if (await closed !== 0 || tail) throw new Error("Incomplete Git file list during release audit");
}

export async function auditSources(launch = spawn, readSource = name => fs.existsSync(path.join(root, name)) ? read(name) : "") {
	const issues = { retained: false, generated: false, privateMarker: false, shellEnabled: false, stringExec: false };
	for (const tracked of [true, false]) {
		const options = tracked ? ["--cached"] : ["--others", "--exclude-standard"];
		for await (const name of gitPaths(launch, options)) {
			if (/^\.agent-trash(?:\/|$)/i.test(name)) {
				if (tracked) issues.retained = true;
				continue;
			}
			if (tracked && /^(?:main\.js|data\.json)$/i.test(name)) issues.generated = true;
			if (!publicTextExtensions.has(path.extname(name).toLowerCase()) && !publicTextNames.has(path.basename(name))) continue;
			const text = readSource(name);
			if (hasPrivateMarker(text)) issues.privateMarker = true;
			if (/shell\s*:\s*true/.test(text)) issues.shellEnabled = true;
			if (/child_process[^\n]*\.exec\s*\(/.test(text)) issues.stringExec = true;
		}
	}
	return issues;
}

if (process.argv[1] && !path.relative(fs.realpathSync(process.argv[1]), fileURLToPath(import.meta.url))) {
	const manifest = json("manifest.json");
	const pkg = json("package.json");
	const versions = json("versions.json");
	const failures = [];
	const pass = [];

	function check(condition, message) {
		(condition ? pass : failures).push(message);
	}

	check(/^[a-z0-9-]+$/.test(manifest.id), "Manifest ID uses community-safe characters");
	check(!manifest.id.includes("obsidian"), "Manifest ID does not contain the reserved word obsidian");
	check(/^\d+\.\d+\.\d+$/.test(manifest.version), "Manifest version is strict SemVer x.y.z");
	check(manifest.version === pkg.version, "package.json and manifest.json versions match");
	check(versions[manifest.version] === manifest.minAppVersion, "versions.json contains the current compatibility entry");
	check(manifest.isDesktopOnly === true, "Desktop-only boundary is declared for Node.js process access");
	check(String(manifest.description || "").length <= 250, "Manifest description is at most 250 characters");
	check(String(manifest.description || "").endsWith("."), "Manifest description ends with a period");
	check(Boolean(manifest.author) && Boolean(manifest.authorUrl), "Author and author URL are present");
	check(manifest.id === "research-agent-reader", "Manifest uses the confirmed permanent plugin ID");
	check(manifest.name === "Research Agent Reader", "Manifest uses the confirmed public display name");

	for (const relativePath of ["README.md", "LICENSE", "THIRD_PARTY_NOTICES.md", "SECURITY.md", "manifest.json", "versions.json", "main.js", "styles.css"]) {
		check(fs.existsSync(path.join(root, relativePath)), `${relativePath} exists`);
	}

	const readme = read("README.md");
	check(/no client-side telemetry/i.test(readme), "README discloses the telemetry policy");
	check(/outside the vault/i.test(readme), "README discloses access outside the Vault");
	check(/upload a selected document/i.test(readme), "README discloses optional remote document upload");
	check(/does not download, install, or update/i.test(readme), "README discloses the optional dependency boundary");
	check(/THIRD_PARTY_NOTICES\.md/.test(readme), "README links to third-party notices");

	const sources = await auditSources();
	check(!sources.privateMarker, "Public sources contain no private workspace identity or path");
	const install = { privateMarker: false, key: false, sourceMap: false };
	for (const name of ["main.js", "manifest.json", "styles.css"]) {
		if (!fs.existsSync(path.join(root, name))) continue;
		const text = read(name);
		if (hasPrivateMarker(text)) install.privateMarker = true;
		if (/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/.test(text)) install.key = true;
		if (/\/\/[#@] sourceMappingURL=/.test(text)) install.sourceMap = true;
	}
	check(!install.privateMarker, "Install assets contain no known private workspace markers");
	check(!install.key, "Install assets contain no private key headers");
	check(!install.sourceMap, "Install assets omit development source maps");
	check(!sources.shellEnabled, "Process launches do not enable shell mode");
	check(!sources.stringExec, "Public sources do not use string-based child_process.exec");
	check(!sources.generated, "Generated main.js and private data.json are not tracked");
	check(!sources.retained, "Local .agent-trash artifacts are not tracked");

	for (const message of pass) process.stdout.write(`PASS  ${message}\n`);
	if (failures.length) {
		for (const message of failures) process.stderr.write(`FAIL  ${message}\n`);
		process.exitCode = 1;
	} else {
		process.stdout.write(`PUBLIC_RELEASE_AUDIT_OK (${pass.length} checks)\n`);
	}
}
