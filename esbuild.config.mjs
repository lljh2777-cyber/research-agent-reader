import * as esbuild from "esbuild";
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { footer, stampBundle } from "./scripts/build-identity.mjs";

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
	write: false,
	plugins: [{
		name: "reader-build-identity",
		setup(build) {
			build.onEnd(async result => {
				if (result.errors.length) return;
				const [bundle] = result.outputFiles;
				await writeFile(bundle.path, stampBundle(build.initialOptions.absWorkingDir, bundle, watch));
			});
		},
	}],
	banner: {
		js: "/* This file is generated from src/. Run `pnpm build`; do not edit main.js directly. */",
	},
	footer: { js: footer },
};

if (watch) {
	const context = await esbuild.context(buildOptions);
	await context.watch();
	console.log("Watching Agent Dashboard TypeScript sources...");
} else {
	await esbuild.build(buildOptions);
}
