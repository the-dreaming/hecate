# Hecate

A Pi package that registers the `hecate/auto` virtual model. It classifies each request locally and selects one of the configured physical models for quick, balanced, or complex work.

**Reference:** Hecate is an ancient, primordial triple goddess who manifests as three women representing the Maiden, the Mother, and the Crone. They are who embodies fate, magic, crossroads, and the inescapable consequences of human and immortal choices.

## Installation

Install a specific release from GitHub (recommended for reproducible installations):

```sh
pi install git:github.com/the-dreaming/hecate@v0.1.0
```

Replace `v0.1.0` with an existing release tag. Pinned tags do not advance automatically; install a newer tag to upgrade.

Alternatively, install without a tag to follow the repository's default reference:

```sh
pi install git:github.com/the-dreaming/hecate
```

Run `pi list` to inspect installed packages and `pi update --extensions` to update unpinned Git-based packages.

In an already-open Pi session, run `/reload`. Then:

```text
/hecate setup
/hecate on
```

## Uninstallation

Remove the GitHub package from Pi using the same source used to install it. For example, for the pinned release above:

```sh
pi remove git:github.com/the-dreaming/hecate@v0.1.0
```

Use `pi list` to find the configured source if needed.

This does not delete the configuration saved in `<agent-dir>/hecate.json`. Remove the configuration separately if desired. Run `/reload` in any open Pi session after uninstalling.

## Setup

`/hecate setup` lists physical models available and authenticated in Pi. If more than one provider is available, it asks you to choose **one**; Hecate does not automatically mix providers. It then suggests a model for each tier. Accept the suggestions or choose all three models manually. Before saving, the command asks for confirmation and shows which models may receive the conversation history. Canceling at any step preserves the previous configuration.

Suggestions are heuristic, based on name indicators (such as `mini`, `flash`, `sonnet`, `pro`, `opus`, `luna`, `terra`, `sol`), reasoning support, context window, and catalog pricing when comparable. Unknown names can still be selected. **This is not a benchmark or a guarantee of quality, price, or actual access**; review suggestions, especially for unrecognized providers and models. Zero or unknown cost values are not treated as confirmed free pricing. If only one model is available, it can serve all three tiers.

Configuration is stored in `<agent-dir>/hecate.json`, usually `~/.pi/agent/hecate.json`, and is shared across projects. `PI_CODING_AGENT_DIR` and `--agent-dir` follow Pi's own directory resolution. The file contains model identifiers, not credentials. Catalog or authentication changes can make a model unavailable; run `/hecate setup` again to update your selections.

Setup requires an interactive UI and does not change the selected model or default. The installed extension loads automatically when Pi starts; in an open session, use `/reload`. This makes `hecate/auto` available but does not select it.

After setup, choose how to activate it:

- **Current session:** run `/hecate on` to select `hecate/auto` with the `medium` thinking level.
- **Default for new sessions:** choose `hecate/auto` in `/model` and press Ctrl+S. Resumed sessions restore their previous selection.
- **For a specific session:** run `pi --model hecate/auto --thinking medium`. This does not change the default.

## Routing

Request classification is local and makes no extra API calls:

- `quick`: greetings and some short translation or summarization requests.
- `balanced`: tasks that do not match the other rules.
- `deep`: security, architecture, migration, concurrency, repeated failures, or long requests.
- Short follow-ups such as “continue” preserve the previous tier when available.

`/thinking` sets the virtual model's preference: `low` favors speed but does not downgrade recognized high-risk tasks; `medium` applies the rules; `high` favors complex work. The requested physical effort is `low`, `medium`, or `high` according to the selected tier; Pi adjusts it to the physical model's supported levels.

During tool calls and ordinary retries, Hecate keeps the same model and effort. On retries actually performed by Pi, recognized usage-limit, availability, and context errors may switch to another of the three configured choices. No additional attempts are created. Hecate uses the full provider and model identity to avoid retrying failed candidates.

Hecate accounts for images and Pi's context estimate, preferring configured models that can fit the conversation with a 15% and 16,000-token margin. If none fit, Pi remains responsible for compaction. If no configured model is authenticated or image-compatible, Hecate reports an error; it never sends the conversation history to a model outside the configuration.

Classification is approximate and limited to Portuguese and English words and patterns. Model names do not guarantee speed or capability. Hecate does not check real-time prices or enforce spending limits. Model changes may invalidate cache. Pi's footer shows the selected physical model, and `/session` displays usage by model.

## Commands

```text
/hecate setup          suggest, review, and save models
/hecate on             select hecate/auto for this session
/hecate models         show selections and availability
/hecate status         show the latest decision since load
/hecate test <request> preview local classification
```

`test` does not call the API or simulate context, availability, or images. `status` reports only the loaded instance; persisted session responses identify the physical models actually used.

## Releases

Run the **Release** GitHub Actions workflow on `main` to publish a stable release. The first release requires the `explicit` option and a version such as `v0.1.0`; subsequent releases may use `patch`, `minor`, or an explicit higher version. The workflow runs tests, creates an annotated Git tag, and publishes a GitHub release. Git tags are the release version source; `package.json` remains at `0.0.0`.

## Development

Requires Node.js with native TypeScript execution support (Node 22.18+). No additional test dependencies are needed:

```sh
npm test
pi --no-extensions -e ./index.ts --list-models hecate
```

The package does not install copies of Pi libraries; they are provided by the host. Code is organized into `configuration.ts` (persistence and suggestions), `setup.ts` (interaction), `policy.ts` (classification and routing), and `index.ts` (Pi integration).
