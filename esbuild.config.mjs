import * as esbuild from "esbuild";
import { fileURLToPath } from "node:url";

const watch = process.argv.includes("--watch");

const buildOptions = {
	absWorkingDir: fileURLToPath(new URL(".", import.meta.url)),
	entryPoints: ["src/main.ts"],
	define: { RAR_DEVELOPMENT: JSON.stringify(watch) },
	bundle: true,
	external: ["obsidian", "electron", "@codemirror/state", "@codemirror/view"],
	format: "cjs",
	platform: "node",
	target: "es2020",
	charset: "utf8",
	logLevel: "info",
	minify: !watch,
	sourcemap: watch ? "inline" : false,
	treeShaking: true,
	loader: { ".md": "text" },
	outfile: "main.js",
	banner: {
		js: "/* This file is generated from src/. Run `pnpm build`; do not edit main.js directly. */",
	},
	footer: {
		js: "module.exports = module.exports.default;",
	},
};

if (watch) {
	const context = await esbuild.context(buildOptions);
	await context.watch();
	console.log("Watching Agent Dashboard TypeScript sources...");
} else {
	await esbuild.build(buildOptions);
}
