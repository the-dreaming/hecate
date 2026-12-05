# Hecate

A Pi package that registers the `hecate/auto` virtual model. It uses a local Laya classifier to route requests to configured models for quick, balanced, or complex work.

**Reference:** Hecate is an ancient, primordial triple goddess who manifests as three women representing the Maiden, the Mother, and the Crone. They are who embodies fate, magic, crossroads, and the inescapable consequences of human and immortal choices.

## Installation

Install the `stable` channel, which follows manually promoted releases:

```sh
pi install git:github.com/the-dreaming/hecate@stable
```

To follow each newly published release automatically when running `pi update --extensions`, install the `latest` channel instead:

```sh
pi install git:github.com/the-dreaming/hecate@latest
```

- **`stable`** follows releases manually promoted through the **Promote stable** workflow.
- **`latest`** follows every release published through the **Release** workflow.

Both channels point to tagged release commits, keeping the extension and its helper on matching versions. You can also pin a specific tag such as `@v0.2.0`. Run `pi list` to inspect installed packages.

To update a channel installation, run `pi update --extensions` and then `/reload` in an open Pi session. After an update, run `/hecate setup` to approve and install the helper for the new release; your existing model configuration remains until you confirm a replacement. Pinned tags do not advance with updates; install a newer tag to upgrade.

The helper is published for macOS and Linux on ARM64 and x64. The Linux builds target Ubuntu 24.04. No Go installation or C/C++ toolchain is needed to use a release.

In an already-open Pi session, run `/reload`. Then:

```text
/hecate setup
/hecate on
```

## Uninstallation

Remove the GitHub package from Pi using the same source used to install it. For example, for the stable channel:

```sh
pi remove git:github.com/the-dreaming/hecate@stable
```

Use `pi list` to find the configured source if needed.

This does not delete `<agent-dir>/hecate.json` or the helper and model cache in `<agent-dir>/hecate/`. Remove those files separately if desired. Run `/reload` in any open Pi session after uninstalling.

## Setup

`/hecate setup` first asks for permission to prepare Hecate. If needed, it downloads the platform-specific helper from the matching Hecate release and verifies it against `checksums.txt` before execution. Hecate then downloads the English Laya Q8_0 model from Hugging Face (about 429 MiB) and verifies its pinned SHA-256 checksum. Cached files are reused, and `/hecate on` does not download them.

Once Hecate is ready, choose **one** authenticated provider. Hecate suggests a model for each tier using local catalog data: model IDs, reasoning support, context windows, and listed prices. The recommendations are not benchmarks; review them, then accept them or choose models manually. If Hecate cannot suggest a model, setup offers manual selection. A single available model can serve all three tiers.

Before saving, setup shows which models may receive the conversation history. Canceling or failing setup preserves the previous configuration, though downloaded files stay cached.

Configuration is stored in `<agent-dir>/hecate.json`, usually `~/.pi/agent/hecate.json`, and is shared across projects. `PI_CODING_AGENT_DIR` and `--agent-dir` follow Pi's own directory resolution. The file contains model identifiers, not credentials. Catalog or authentication changes can make a model unavailable; run `/hecate setup` again to update your selections.

Setup requires an interactive UI and does not change the selected model or default. The installed extension loads automatically when Pi starts; in an open session, use `/reload`. This makes `hecate/auto` available but does not select it.

After setup, choose how to activate it:

- **Current session:** run `/hecate on` to select `hecate/auto` with the `medium` thinking level.
- **Default for new sessions:** choose `hecate/auto` in `/model` and press Ctrl+S. Resumed sessions restore their previous selection.
- **For a specific session:** run `pi --model hecate/auto`. This does not change the default.

## Routing

Hecate passes only the latest user text to the local helper, not the full transcript, tools, or images. Hecate answers two separate questions: whether the request asks for high-impact work (such as work affecting production, access control, sensitive data, or money), and how much effort it requires (`quick`, `balanced`, or `deep`). Hecate selects `deep` for high-impact work; otherwise it uses the workload tier. The local classifier uses a 1,024-token total context, including its questions and special tokens; longer inputs default to `deep`. This is a conservative initial ceiling, not a guarantee of accuracy, and longer inputs can be slower and harder to classify reliably. Requests without text start at `balanced`.

The physical thinking effort is `low`, `medium`, or `high` according to the dispatched tier; Pi adjusts it to the physical model's supported levels. The virtual model offers only `medium` (automatic routing).

During tool calls and ordinary retries, Hecate keeps the same model and effort. On retries actually performed by Pi, recognized usage-limit, availability, and context errors may switch to another of the three configured choices. No additional attempts are created. Hecate uses the full provider and model identity to avoid retrying failed candidates.

Hecate accounts for images and Pi's context estimate, preferring configured models that can fit the conversation with a 15% and 16,000-token margin. If none fit, Pi remains responsible for compaction. If no configured model is authenticated or image-compatible, Hecate reports an error; it never sends the conversation history to a model outside the configuration.

The classifier can miss consequential tasks or misjudge workload, especially when the request is implicit, depends on earlier turns, or is not in English. Impact detection guides model routing; it is not a safety or access control. The helper runs locally, stays loaded for the session, and does not call a classification API. If the helper is unavailable or inference fails, Hecate reports an error rather than reverting to keyword rules. Model names do not guarantee speed or capability. Hecate does not check real-time prices or enforce spending limits. Model changes may invalidate cache. Pi's footer shows the selected physical model, and `/session` displays usage by model.

## Commands

```text
/hecate setup          configure models and prepare the local classifier
/hecate on             select hecate/auto for this session
/hecate models         show selections and availability
/hecate status         show the latest decision since load
/hecate test <request> preview local classification
```

`test` shows the local decision time and does not call the API or simulate context, availability, or images. The footer and `status` show the most recent classification time when available; this includes waiting for the local helper but excludes the physical model's response. `status` reports only the loaded instance; persisted session responses identify the physical models actually used.

## Releases

Run the **Release** GitHub Actions workflow on `main` to publish a release. The first release requires the `explicit` option and a version such as `v0.1.0`; subsequent releases may use `patch`, `minor`, or an explicit higher version. The workflow runs tests, builds platform-specific Hecate helpers, generates `checksums.txt`, creates an annotated Git tag, and publishes the binaries with the GitHub release. After publication, it advances `latest` to the tagged commit. Each release must use a distinct commit so that Hecate can identify its matching helper.

Run the **Promote stable** workflow on `main` with a published version tag to move `stable` to that release. The workflow checks that the release is neither a draft nor a prerelease and has all helper binaries and checksums; it also supports rolling back to an earlier release. Git tags are the release version source; `package.json` remains at `0.0.0`.

## Development

Node.js 22.18+ runs the TypeScript tests without additional dependencies:

```sh
npm test
```

To run the extension from an untagged checkout, build the helper with Go 1.25.5+, Git, Make, CMake, a C/C++ compiler, and pkg-config. Then start Pi with the helper path and run `/hecate setup`:

```sh
bash scripts/build-bridge.sh
HECATE_DECIDER_PATH="$PWD/dist/hecate-decider" pi --no-extensions -e ./index.ts
```

The development override runs the specified local executable instead of downloading a release asset. To include the real-model tests in the build, set `HECATE_TEST_MODEL_DIR` to a prepared model cache (for example, `~/.pi/agent/hecate/models` with the default Pi agent directory).
