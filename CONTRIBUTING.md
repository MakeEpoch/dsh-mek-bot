# Contributing to dsh-mek-bot

English | [中文](CONTRIBUTING.zh.md)

The [plugin](README.md) runs in DSH Sessions through public plugin APIs. Keep the host installation intact. See [integration boundaries](docs/makeepoch-integration.md) for the native UI and runtime.

## How we work

- Branch from and open PRs against `main` in MakeEpoch/dsh-mek-bot. Keep pushed history intact. Link the relevant issue, describe the user-visible change and leave [CHANGELOG.md](CHANGELOG.md) to the release maintainer.
- Coordinate assigned issues with their owner. The maintainer decides product direction, architecture, changes to agreed designs and releases. See the [triage guide](.agents/skills/issue-triage/SKILL.md) for issue handling.
- Use English imperative commit subjects and credit the human author only. Use original material. For compatible third-party code, record the source and license in [NOTICE](NOTICE).
- Update affected guides when behavior changes. Update the [README](README.md) for installation and quick start, the [integration notes](docs/makeepoch-integration.md) for host contracts and the [merge log](docs/fork-vs-upstream.md) for upstream adoption.

## Verification

Use Node.js 24 at the repository root. Run `npm ci` and `npm run harness` for initial setup. DSH supplies the peer dependencies at runtime.

- For documentation, check links and commands against source. For shipped docs, inspect the archive from `npm pack --ignore-scripts`.
- For the client, edit `src/client/`, run `npm run build` and commit `client.js` with the source. Resolve conflicts in source and regenerate. Follow [style checks](test/style-debt.test.js) and only reduce existing exceptions.
- For plugin code, run `npm test`, `node scripts/build-client.mjs --check` and `npm run lint`. For host or entry changes also run `npm run check -- --only smoke` with the DSH CLI and pnpm.
- For UI changes, verify affected flows in a real browser using the [test plan](docs/dev/mek-ui-testing.md). For upstream merges, also test in isolated DSH. For releases, follow the [release checklist](docs/dev/release-checklist.md).

Use the mock model and disposable profiles. Stop test services when finished. Report the tested build, environment, results and gaps.

## Report a problem

Include the plugin and DSH versions, installation method, OS, steps, expected result and actual error. Redact credentials, private conversations and personal data from logs and screenshots. Report security issues privately through the repository’s Security tab. Use [Discussions](https://github.com/MakeEpoch/dsh-mek-bot/discussions) for questions and ideas.

Contributions are licensed under [Apache 2.0](LICENSE).
