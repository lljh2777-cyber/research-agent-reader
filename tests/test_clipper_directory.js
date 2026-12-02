"use strict";
const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const {loadReading} = require("./reading-test-helpers");
const hash = value => createHash("sha256").update(value).digest("hex");
const original = '---\ntitle: Example\nsource: https://example.org/article/1\n---\n# Results\n\nSource paragraph.\n';
const files = new Map([["Nested/first/paper.md", Buffer.from(original)]]);
const secondFiles = new Map([["Nested/first/paper.md", Buffer.from(original.replace("article/1", "article/2"))]]);
const stores = new Map([["/example", files], ["/second", secondFiles]]);
let secondReads = 0;
class ReadOnlyStorage {
	constructor(root) { this.root = root; }
	async read(name) {
		assert.ok(!name.startsWith("../"));
		if (this.root === "/second") secondReads++;
		return stores.get(this.root).get(name) || null;
	}
}
const api = loadReading("library/clipper.ts", {"../sources/storage": {FileSourceStorage: ReadOnlyStorage}});
const appFor = root => ({ vault: {
	adapter: { getBasePath: () => root },
	getMarkdownFiles: () => [...stores.get(root).keys(), "../other/paper.md"].map(path => ({ name: path.split("/").at(-1), path })),
	getFileByPath: name => stores.get(root).has(name) ? { path: name } : null,
}});
(async () => {
	const app = appFor("/example"), second = appFor("/second");
	app.settings = { clipperDirectory: "/second" };
	api.useVaultClippings(app);
	api.useVaultClippings(second);
	const catalog = api.requireClipper(app);
	const [first] = (await catalog.scan()).papers;
	assert.equal(first.bilingual, false);
	assert.equal(first.englishDigest, hash(original));
	const source = api.clipSource(first).id;
	assert.equal(await catalog.text(source), original);
	assert.equal(await catalog.vaultFile(source + ".annotations.md"), "Nested/first/paper.md.annotations.md");
	assert.equal(api.hasCurrentReadingFile(app, source), true);
	assert.equal(secondReads, 0);
	const [foreign] = (await api.requireClipper(second).scan()).papers;
	assert.notEqual(foreign.key, first.key);
	assert.equal(api.hasCurrentReadingFile(app, api.clipSource(foreign).id), false);
	await assert.rejects(catalog.vaultFile(api.clipSource(foreign).id + ".annotations.md"), /当前库找不到/);
	const docs = loadReading("annotations/document-store.ts", { "../library/clipper": api });
	app.vault.getAbstractFileByPath = app.vault.getFileByPath;
	app.vault.create = async (name, text) => { assert.ok(!files.has(name)); files.set(name, Buffer.from(text)); };
	const sidecar = await docs.articleAnnotationPath(app, source);
	await docs.createAnnotationDocument(app, sidecar, "My local note");
	assert.equal(files.get("Nested/first/paper.md.annotations.md").toString(), "My local note");
	assert.equal(secondFiles.size, 1);
	await assert.rejects(docs.articleAnnotationPath(app, api.clipSource(foreign).id), /当前库找不到/);
	files.set("Nested/first/translation.json", Buffer.from(JSON.stringify({doi:"10.1234/a"})));
	files.set("Nested/first/paper.zh-CN.md", Buffer.from("# 结果\n"));
	const [paired] = (await catalog.scan()).papers;
	assert.equal(paired.key, first.key); assert.equal(paired.bilingual, true);
	for (const [name, bytes] of [...files]) {
		files.delete(name); files.set(name.replace("Nested/first/", "renamed/"), bytes);
	}
	assert.equal(await catalog.text(source), original);
	files.set("copy/paper.md", Buffer.from(original));
	const conflict = await catalog.scan();
	assert.equal(conflict.papers.length, 0); assert.equal(conflict.issues.length, 1);
	await assert.rejects(catalog.text(source));
	assert.equal(await catalog.sourceForFile("/example/copy/paper.md"), undefined);
	console.log("CLIPPER_DIRECTORY_OK: independent vaults, local annotation paths, translation, relocation and duplicate identity");
})().catch(error => { console.error(error); process.exitCode = 1; });
