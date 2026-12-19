# dsh-mek-bot

This repository ships a native DSH plugin from the root (`mek.js`). Target MakeEpoch’s `main`. Upstream DS-Bot plans describe their own versions. Use the [integration notes](docs/makeepoch-integration.md) for this fork.

- Use public DSH APIs and Sessions. Keep one Bot launcher, the conversation list at the top and overlays inside the Bot scene. Preserve host navigation, task ownership, review, team operations and shared events when adapting upstream changes.
- Edit `src/client/`, run `npm run build` and include the generated `client.js`. Keep UI strings translatable and update the affected Chinese guide when behavior changes.
- Follow the [checks for the change](CONTRIBUTING.md#verification). UI changes need real-browser evidence. Use isolated `.dsh-test-*` profiles with the mock model. Keep personal DSH data and credentials out of tests and evidence.
- Record upstream adaptations in the [merge log](docs/fork-vs-upstream.md). Integrate verified work into local `main`. Push, release and deployment follow the user’s instructions.
