# Research Agent Reader

English | [简体中文](README.zh-CN.md)

Research Agent Reader is a desktop Obsidian plugin for evidence-first academic reading and personal knowledge building: organize papers, read across Markdown and PDF layouts, capture non-destructive annotations and excerpts, and synthesize notes with optional AI assistance.

## Desktop trial available for download

Download the three [0.94.2 release files](https://github.com/lljh2777-cyber/research-agent-reader/releases/tag/0.94.2) and follow [Installation](#installation). This limited desktop trial focuses on reopening a paper and resuming its reading thread. See the [0.94.2 release notes](docs/releases/0.94.2.md) for the tested scope and known issues. The plugin is not yet in the Obsidian Community Plugins directory.

The interface is primarily Simplified Chinese. English localization is planned before the first stable community release.

## Core Capabilities

**Development build.** The feature guide, quick start and vault layout below describe the working branch. The 13-week reading heatmap, cross-topic review, indexed topic history, multi-paper comparison and custom paper and note folders require a [development install](#development-install). The manifest version can still be `0.94.2`. See the [changelog](CHANGELOG.md) and [roadmap](docs/development-roadmap.md).

- **Workbench & Reading Activity**: Resume your last paper and reading position from a single **Continue Reading** card, track focus time on a 13-week local reading heatmap, and jump directly to the Paper Library, Topic Study, or pending tasks.
- **Paper Library & Intake**: Maintain one record per paper—from metadata-only entries (DOI, PMID, PMCID, or supported publisher URLs) to local PDFs, PMC/Unpaywall full text, JATS XML, MinerU packages, and Paper Clipper folders. Track manual reading states, primary notes, and linked code repositories.
- **Multi-Mode Literature Reader**: Read in a focused single-pane editorial layout or switch to two-pane modes—English/Chinese bilingual split with paragraph-level sync, Markdown + PDF split, or text + figures/captions split. Layouts, pane widths, and exact scroll/page positions are restored per paper. See [Manual Split Reading](docs/manual-split-reading.md).
- **Non-Destructive Annotations & Five-Color Excerpts**: Select text in Markdown or PDF to capture a five-color highlight via the radial color picker, write a personal note, or request an optional AI explanation with follow-up discussion. Annotations are saved outside the source file (`<source>.annotations.md` or `wiki/annotations/`) so original papers are never modified, while source quotes, personal notes, and AI output remain visually distinct. See [Annotation Colors](docs/annotation-colors.md).
- **Topic Study**: Study a concept, question, or set of papers on an interactive mind map with side-by-side or inline Q&A. Switch context scope between **Free Discussion**, **Selected Papers**, and **Full Vault** without leaving the current branch; citations link back to exact passages, PDF pages, or notes.

## Quick Start

1. Follow [Installation](#installation) to enable your chosen build in Obsidian Desktop (`1.11.4+`). Check the installation source before looking for development features.
2. In **Paper Library**, choose **Add paper** and enter a DOI, PMID, PMCID, supported link, absolute path to a local PDF, or title. You can register a title manually. Identifier lookup requires a network connection.
3. Open a paper in **Paper Library**. The first visit defaults to a single pane. Later visits resume your last layout when available. You can also open a Markdown or PDF file directly. Right-click and choose **Select reading mode…** to pair files or view the current Markdown alongside its figures and captions.
4. Select text to highlight it or write a note. Reading and local annotations work offline without an AI account. For AI explanations and Topic Study, configure a Direct API profile in **Settings → Research Agent Reader**. A local CLI can also provide standalone text explanations ([Settings Guide](docs/settings.md)).

Try the [two-paper exercise and review checklist (Chinese)](docs/trial-acceptance.md) with a development build. Generating answers requires a model and may incur charges. Bibliographic metadata alone cannot establish findings. Check each claim against the cited text. [Back up your learning records](docs/storage-restore-check.md) separately from the plugin files.

## Vault Layout

Research Agent Reader works directly in your active Obsidian vault and lets you choose your own literature and note directories. A typical Paper Clipper–compatible workspace looks like this:

```text
papers/                            # Literature root (user-configurable)
  <paper-folder>/
    paper.md                       # Source Markdown (e.g. English)
    paper.zh-CN.md                 # Optional translation
    paper.md.annotations.md        # Annotations & excerpts for paper.md
    paper.zh-CN.md.annotations.md  # Annotations & excerpts for paper.zh-CN.md
    images/                        # Shared figures
    <original>.pdf                 # Optional PDF alongside Markdown
wiki/                              # Personal knowledge notes
```

The library discovers loose Markdown and PDF files under the selected literature directory, including nested folders. The default is `papers/`. The default collection index is `papers/index.md`. Managed PDF, JATS and MinerU packages retain their own layout and validation rules. Personal annotations on papers in the literature directory are stored beside the source. Authored Wiki notes can also use inline annotation links.

Knowledge search reads categories such as `sources/` and `methods/` under your selected notes directory and continues to find existing `wiki/` notes. Reading answers cite the files at their actual vault paths.

`papers/`, `wiki/`, and `Clippings/` are treated as isolated content roots—avoid creating wikilinks or Markdown links directly across these roots. The built-in vault health check audits `wiki/` and top-level Markdown files, applying only a lightweight cross-root boundary check to `papers/` and `Clippings/`.

<details>
<summary>Validated MinerU package layout (optional)</summary>

```text
papers/<citekey>/
├─ article.md
├─ mineru-result.json
├─ images/
└─ _extraction/
   ├─ manifest.json
   ├─ validation.json
   ├─ viewer-index.json
   ├─ visual-repair.json
   ├─ visual-candidates.json   # bounded review packet; never auto-applied
   └─ source.pdf               # optional; enables PDF crop reconstruction
```

Native MinerU intake generates versioned viewer sidecars in an atomic staging directory and records their sizes and SHA-256 hashes in `manifest.json` for integrity checks (not cryptographic publisher signatures). Older packages without sidecars are reconstructed in memory and fail closed to original assets on mismatch.

</details>

## Optional & Advanced Capabilities

Every external service, model provider, and local CLI is strictly optional.

| Capability | Description | Documentation |
| --- | --- | --- |
| **Settings & Model Profiles** | Quick-access settings, category filters, global search, Direct API profiles, and web search (native or Tavily). | [Settings Guide](docs/settings.md) |
| **Local CLI Annotation Backends** | Run standalone text annotations with user-selected models via local CodeBuddy, Qoder CLI CN, or OpenCode. | [CLI Annotation Backends](docs/cli-annotation-backends.md) |
| **Interactive Deep Reading & Assistant** | Guided main-path reading, branch discussions, bounded tool traces, and structured action cards for PDFs, MinerU, and JATS. | [Interactive Reading](docs/interactive-reading.md) · [Reading Assistant](docs/reading-assistant.md) |
| **Hybrid Semantic Retrieval** | Optional local vector index with SiliconFlow BGE hybrid search and reranking. | [Semantic Retrieval](docs/semantic-retrieval.md) |
| **Knowledge Curation & Drafts** | Preview-first excerpt supplementation, manual revision history, and controlled knowledge page creation. | [Knowledge Curation](docs/knowledge-curation.md) |
| **Code Reading** | Interactive reading for Python/R files and small projects with line-referenced learning notes. | [Code Reading](docs/code-reading.md) |
| **Research Vault Toolkit** | Optional external workspace toolkit for batch deep reading, linting, and OKF export (discovered only when explicitly configured or containing `AGENTS.md` and `tool-library/scripts/run_vault_action.py`). | [Companion Toolkit](docs/companion-toolkit.md) |

For the simplified product architecture and interaction conventions, see [Reader Simplification Spec](docs/reader-simplification.md).

## Requirements

- **Obsidian Desktop `1.11.4` or later**. Mobile is not supported because the plugin uses Node.js APIs and can launch explicitly configured local processes.
- Core reading, library browsing, and local annotations require **no AI account**, **no Python**, and **no external toolkit**.
- The optional agent action that creates an article Wiki note requires a standalone Node.js executable on PATH.
- The plugin does not download, install, or update external scripts, agent CLIs, models, or other dependencies. Missing optional tools are reported cleanly and never block the reader or built-in health check.

## Installation

### Release install (0.94.2 limited desktop trial)

1. Download `main.js`, `manifest.json`, and `styles.css` from [Release 0.94.2](https://github.com/lljh2777-cyber/research-agent-reader/releases/tag/0.94.2).
2. Place all three files into `<vault>/.obsidian/plugins/research-agent-reader/`. If you use a custom Obsidian configuration folder, substitute its name for `.obsidian`.
3. Enable **Research Agent Reader** under **Settings → Community plugins**. To update an existing install, disable the plugin, replace the three files, and re-enable it.

### Beta install (BRAT)

Install the **BRAT** community plugin, add `https://github.com/lljh2777-cyber/research-agent-reader`, and select a published release. BRAT follows releases and does not install the working branch. Release tags match `manifest.json` verbatim without a `v` prefix.

### Development install

```powershell
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
```

Copy only `main.js`, `manifest.json`, and `styles.css` into `<test-vault>/.obsidian/plugins/research-agent-reader/` and enable the plugin in a separate test vault.

### Reporting a problem

Include your installation source and build identity. In **Settings → Research Agent Reader**, search for `构建标识` and choose `复制构建标识`. This copies the version, build type, Git revision when available and bundle fingerprint. For the published `0.94.2` files, which predate this control, give the version and release URL or BRAT tag. Omit private files, paths and credentials.

## Privacy, Permissions & Trust Boundaries

Research Agent Reader contains **no client-side telemetry** and does not load advertising.

Depending on features the user explicitly configures or invokes, the plugin may:

- read and write files in the active Obsidian vault;
- read a user-configured project directory outside the vault (never inferred automatically on a clean install);
- launch explicitly configured local processes (`Codex CLI`, `Claude Code`, `OpenCode`, `CodeBuddy`, `Qoder CLI CN`, `MinerU`, `Python`, `R`, or `Obsidian CLI`) using their existing authentication; private temporary launch descriptors or isolated OpenCode caches are retained locally without automatic deletion;
- query model catalogues (CodeBuddy, Qoder CLI CN, OpenCode) and Qoder CN quota buckets on manual refresh without sending Vault content or model tasks;
- send selected prompts, retrieved note excerpts, explicitly attached images, or a bounded first-page PDF excerpt (for paper-intake identity checks; local PDF preflight never sends absolute file paths) to a configured model provider;
- upload a selected document to the configured MinerU service only after explicit user confirmation;
- query public Europe PMC / Crossref metadata by paper identifier and download PMC or Unpaywall-discovered PDFs over direct HTTPS (no cookies, API keys, or model calls; targets and redirects pass public-address checks; optional Unpaywall lookup sends the DOI and your configured contact email);
- store bounded task records in local `data.json` and full completed-task outputs under `.obsidian/plugins/research-agent-reader/task-output/dashboard-runs/` (removable via **Clear completed tasks**).

Direct API keys and optional MinerU tokens are referenced via **Obsidian SecretStorage**—only the secret name is stored in `data.json`. Users are responsible for reviewing the terms and privacy policies of any external service they enable. See [SECURITY.md](SECURITY.md) for vulnerability reporting and detailed trust boundaries.

## Development

```powershell
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
pnpm test
pnpm verify:public
```

- `main.js` is a generated build artifact and is excluded from version control.
- Register new test entry points in [tests/test-manifest.cjs](tests/test-manifest.cjs). Run `pnpm test:manifest` to find unlisted, missing or duplicate entries. `pnpm test:offline` runs the in-memory suite. `pnpm test` also runs disk, process and loopback tests. Host, live service, paid, benchmark, upgrade and specialized disk checks have separate requirements in the manifest and [release checklist](docs/release-checklist.md).
- To include private MinerU regression fixtures locally, set `$env:AGENT_DASHBOARD_FIXTURE_WORKSPACE = "D:\path\to\research-workspace"` before running `pnpm test`.
- For Obsidian CLI diagnostics, set `OBSIDIAN_VAULT_NAME` (and optionally `OBSIDIAN_CLI_PATH`) and run `pnpm obsidian:qa`.
- To generate a disposable test vault with the built plugin and public fixtures, run `pnpm test-vault:prepare` (see [Public Release Checklist](docs/release-checklist.md)).
- For retrieval benchmarking, run `pnpm test:retrieval-benchmark` (see [Retrieval Benchmark](docs/retrieval-benchmark.md)).

## License

MIT. See [LICENSE](LICENSE). Third-party integrations and development tools are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
