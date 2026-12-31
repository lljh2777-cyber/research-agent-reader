import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

// Only Git's verified hex revision may enter the bundle. Local paths, branch names
// and arbitrary CI variables are never used as labels.
export function revisionInfo(root, run = spawnSync) {
	if (!existsSync(path.join(root, ".git"))) return {};
	const git = (...args) => run("git", args, { cwd: root, encoding: "utf8", windowsHide: true });
	const head = git("rev-parse", "--verify", "HEAD");
	const revision = head.stdout?.trim();
	if (head.status !== 0 || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision)) return {};
	const status = git("status", "--porcelain", "--", "src", "scripts/build-identity.mjs", "esbuild.config.mjs",
		"manifest.json", "styles.css", "package.json", "pnpm-lock.yaml");
	return { revision, clean: status.status === 0 ? status.stdout === "" : undefined };
}

export function buildIdentity(script, manifest, styles, { revision, clean }, watch, env = process.env) {
	const { version } = JSON.parse(manifest);
	if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Invalid plugin version");
	const tag = !watch && clean && revision && env.GITHUB_ACTIONS === "true" && env.GITHUB_EVENT_NAME === "push"
		&& env.GITHUB_REF === "refs/tags/" + version && env.GITHUB_REF_NAME === version && env.GITHUB_SHA === revision;
	const kind = tag ? "标签构建" : !revision ? "源码构建" : clean === false ? "开发构建（含本地改动）" : "开发构建";
	const digest = createHash("sha256").update(script).update(manifest).update(styles).digest("hex").slice(0, 12);
	return ["Research Agent Reader " + version, kind, revision?.slice(0, 12), digest].filter(Boolean).join(" · ");
}

// Fill a footer slot after bundling so even a source archive or a watch rebuild
// has a content fingerprint. The footer does not shift source map offsets.
const slot = "const RAR_BUILD_ID = null;";
export const footer = "module.exports = module.exports.default;\n" + slot;
export function stampBundle(root, output, watch) {
	const manifest = readFileSync(path.join(root, "manifest.json"), "utf8");
	const styles = readFileSync(path.join(root, "styles.css"));
	const id = buildIdentity(output.contents, manifest, styles, revisionInfo(root), watch);
	const text = output.text;
	const offset = text.lastIndexOf(slot);
	if (offset < 0) throw new Error("Missing build identity slot");
	return text.slice(0, offset) + "const RAR_BUILD_ID = " + JSON.stringify(id) + ";" + text.slice(offset + slot.length);
}
