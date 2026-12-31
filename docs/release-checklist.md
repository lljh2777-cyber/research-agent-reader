# Public release checklist

This checklist separates automated repository checks from the manual Obsidian checks that require a real desktop session.

## Version delivery and publication

A branch push runs CI. Tagging and publishing require authorization for the specific version. Keep the draft unpublished until publication is authorized and all required checks pass.

1. Keep `package.json`, `manifest.json`, and `versions.json` consistent. Update `CHANGELOG.md`, `docs/releases/<version>.md`, and the current-version references at the top of the roadmap and closeout record. Keep both README download links on the available trial until the new files are public. Release notes must retain trial status, known issues, skipped checks, and review gaps.
2. Complete the automated and desktop checks below, commit and push the intended changes, then, with tag authorization, push an annotated tag matching the manifest version exactly, without a `v` prefix. Do not move an existing published tag.
3. Confirm the Windows, macOS, and Linux CI for the tagged commit succeeds. The tag-triggered release workflow rebuilds, runs `verify:public`, checks the version and the upgrade from the pinned trial, attests the artifacts, and creates a draft. Keep the draft unpublished if required checks fail.
4. Inspect the draft with `gh release view <version>`. Confirm its only install assets are `main.js`, `manifest.json`, and `styles.css`, check the uploaded manifest, and confirm the artifact-attestation step succeeded. Use the workflow-built files.
5. With publication authorization, publish the draft using the version's saved release notes and a title retaining the current trial status. For a normal version advance, mark it latest. Verify the public release URL, tag, draft status, and three assets before reporting completion. Then align the download links and feature scope in both READMEs with the published files.

## Automated

- Run `pnpm verify:public` on Windows, macOS, and Linux through CI.
- Register each top-level `tests/test_*`, `tests/obsidian-*` or `tests/benchmark_*` entry once in [the test manifest](../tests/test-manifest.cjs). `pnpm test:manifest` checks the inventory. `pnpm test:offline` runs the in-memory group. `pnpm test` also exercises local disk fixtures, subprocesses and loopback. Run relevant opt-in checks separately and record skips, including unavailable services and paid calls.
- Run `pnpm release:check` in the working tree and in clean CI. Both tracked paths and non-ignored untracked candidates are audited. Keep retained local samples in the ignored root `.agent-trash/`. The audit rejects tracked files there.
- Confirm TypeScript, the minified production build, tests, release metadata, privacy disclosures, and the clean-Vault fixture all pass.
- Confirm `main.js`, `manifest.json`, and `styles.css` are attached individually to a GitHub release whose tag exactly matches `manifest.json` without a `v` prefix.
- Confirm no `data.json`, credentials, private documents, test Vault, or local absolute paths are committed or attached.
- Confirm the README privacy section still discloses plugin-local full task-output sidecars, their possible Vault/model trace content, and the supported cleanup behavior.

## Trial and candidate upgrade

Before tagging, build the candidate and fetch the three published trial files into a new, empty directory outside any active vault. Use the same directory in both commands.

```sh
pnpm build
gh release download 0.94.2 --repo lljh2777-cyber/research-agent-reader --dir .agent-trash/trial-0.94.2 --pattern main.js --pattern manifest.json --pattern styles.css
pnpm test:upgrade .agent-trash/trial-0.94.2
```

The test checks the three SHA-256 digests before loading trial code. It installs both builds in isolated folders under `.agent-trash/` with a simulated Obsidian host and a mock model. It checks empty libraries and history, saves settings, a reading draft and a marked topic answer, then reopens each build. It replaces only the trial's three plugin files and checks the same history twice after upgrade. The tag workflow repeats this check before creating a draft. Keep the baseline pinned until another public release is deliberately selected and its asset digests verified.

For desktop sign-off, use separate disposable test data. Record the trial URL, candidate build identity and host version. Check fresh installs of both builds, then upgrade a copy of the trial test data. Reopen a paper, its selected branch and draft, and a marked topic answer after two reloads. Verify settings and history survive. Never downgrade a live vault. Record desktop results separately from the simulated checks.

## Clean-Vault desktop QA

Run `pnpm test-vault:prepare`, open the reported folder as a separate disposable Vault, and follow its generated QA note.

Before wider testing, use the [first-use and evidence review procedure](trial-acceptance.md). Give participants only the generated `试用任务.md` first. Record assistance, unanswered tasks, and the independent reviewer's findings separately from the offline regression. Retain the tested build identity and [cold and warm desktop timings](topic-study-performance.md).

By default the Vault is generated under `%TEMP%`, where system cleanup tools
(Storage Sense, cleaner utilities) may purge files at any time — if the plugin
folder or QA note disappears, regenerate it. For a QA Vault that survives
cleanup runs, pass a new or empty directory outside Temp. The command checks an explicit destination before writing.

```powershell
pnpm test-vault:prepare --output "E:\path\to\test-vault"
```

Record the following before release:

- Obsidian application and installer versions.
- Operating system and display scaling.
- Plugin enable, disable, reinstall, and settings persistence results.
- Clippings figure/caption extraction and inferred figure numbering.
- Plain Markdown reader opening from every configured directory.
- Built-in health check behavior without Python or a toolkit.
- Missing-toolkit messages for advanced actions.
- Console errors after loading, opening the reader, changing settings, and disabling the plugin.

Do not test development builds in a primary research Vault.

## Screenshots

Capture polished screenshots only from the disposable Vault, with private file names, provider endpoints, credentials, and local paths excluded.

Recommended public images:

1. Reader overview at 1200 × 800 showing body text on the left and figure/caption on the right.
2. Web Clipper Markdown with an inferred `Fig. 1` label.
3. Settings page showing manual reading preferences and the core/optional-toolkit boundary.
4. Dashboard health result showing built-in scope and the excluded `papers/` and `Clippings/` roots.

Keep source screenshots in a future `screenshots/` directory only after they have been reviewed for privacy and licensing.

## Community-directory metadata requiring maintainer confirmation

- Author display name and author URL.
- MIT license ownership year/name.
- Repository owner and URL.
- Whether to accept donations and therefore add `fundingUrl`.

The confirmed public identity is `Research Agent Reader` with the permanent ID `research-agent-reader`. This replaced the unavailable provisional ID `agent-dashboard` before the initial GitHub release. Re-check uniqueness immediately before Community-directory submission because the directory can change.
