# Allen & Heath GLD-80 for Bitfocus Companion

A community-developed control module for the Allen & Heath GLD-80 digital mixing console. Control scenes, faders, mutes and DCAs from Companion and Stream Deck, with an optional configurable scene-slot workflow and live feedback.

**Status:** public preview (0.1.194). Developed and tested with a GLD-80 on firmware 1.63 and Companion 5.1.4. Other GLD models, firmware and host/runtime combinations have not been validated. This is not an official Allen & Heath product. The AH-Net implementation is based on observed protocol behavior, not an officially supported public API.

## Features

- Scene recall and active-scene indication; configurable scene slots and dynamic labels from Companion variables.
- Input and DCA fader and mute controls; absolute and relative levels, live feedback and channel names.
- Configurable Main/SUB mix control (disabled until mapped).
- Saved-scene Copy, including multiple destinations and empty slots.
- Partial Store Mixer, including multiple destinations and empty slots with a compatible template.
- Native saved-scene crossfade editing for one or multiple populated scenes; five captured presets plus opt-in additional presets and custom half-second editing.
- Verified Undo for populated originals, automatic destination backups, protected slots and persistent interrupted-write protection.
- Persistent AH-Net TCP session, negotiated UDP heartbeat and MIDI TCP control. No per-operation reconnect or cooldown in a healthy session.

## Setup

Install through Companion's connection catalog once the module version has been approved by Bitfocus. For development or manual testing, see [Building locally](#building-locally). Use a Companion version supporting module API 2.1 and the Node 26 runtime; Companion 5.1.4 was used during development.

1. Back up the GLD User Show and Companion configuration. Test outside services with the PA isolated and disposable scenes.
2. Add the Allen & Heath GLD-80 connection. Enter the console IPv4 address, MIDI TCP port (51325 by default) and configured MIDI channel (1 by default). No console address is preconfigured. AH-Net TCP 51321 and negotiated UDP ports must be reachable. Wired Ethernet is recommended.
3. Leave live mixer state and scene operations enabled for full functionality. To use MIDI only, disable that setting. Configure scene slots and optional protected scenes and template. Verify output mappings independently; 0 disables each named output.
4. Add all ten Smart Scene Slots in numbered order (even unused slots are needed for the full crossfade menu), Copy Scene, Store Mixer, Set Crossfade Duration and any desired mixer controls. An optional GLD Health key is available under Utilities.
5. Let initial synchronization and Store preparation finish. Test Copy, Store, Crossfade, Undo, scene recall, physical and remote controls, startup order and sustained connectivity before live use.

See [in-app help](companion/HELP.md) for the complete operator workflow and recovery procedures.

## Scene workflow

The same ten smart scene buttons recall scenes in normal operation and become selection or duration controls during scene edits. Start with neutral labels SCENE 1–10, assign actual console scene numbers, and rename the buttons for your event or venue. For crossfade, press Set Crossfade Duration, toggle populated destinations, press the yellow confirmation, then select a duration. No scene is recalled by editing its fade. Custom duration starts at 5.0 s, changes by ±0.5 s within 0–20 s, and requires Apply. See in-app help for the full key layout.

## Important limitations and safeguards

- Store reconstructs **2,752 mapped live parameters** into the destination's saved scene. It is not a native full-console Store. Unmapped data and recall filters are preserved from the destination or configured template. Do not change the mix during Store. Incomplete data blocks the write.
- The five captured crossfade choices are None, ~3s, ~5s, ~10s, 20s. The additional 1s, 15s and custom encoding have not been physically verified; explicitly enable experimental crossfade durations in settings to test them. Verified writes confirm saved bytes, not measured timing.
- Undo restores verified, unchanged populated destinations within the same session. Undo cannot return a newly populated slot to blank. Multi-destination writes are sequential, not atomic; a failure may leave some completed writes.
- Green scene feedback is the last scene requested or observed, not independent proof of the actual recalled scene. Synchronization status protects dependent controls; unknown values may block relative adjustments, toggles or Store.
- The protocol is not fully documented. Extended reliability and cross-firmware compatibility are not established. A network connection or successful simulated test does not guarantee console stability. Avoid other direct AH-Net clients during initial validation. If the console becomes unstable, disable this module and operate the physical console.
- A 35-second new-session guard applies after shutdown or failure, not between normal operations. Serious faults may require explicit recovery after inspecting the console. Never automatically repeat an unverified write or delete recovery records.

## Building locally

Prerequisites: Git, Node.js 26.5 or newer within the Node 26 series, and Yarn 4 (see the `packageManager` field). From the repository root:

```sh
corepack enable
YARN_ENABLE_IMMUTABLE_INSTALLS=false yarn install  # first install creates yarn.lock
yarn build
yarn test
yarn check
yarn package
```

Commit the generated `yarn.lock` after a successful install; subsequent installs should use `yarn install --immutable`. `yarn package` invokes Bitfocus's packaging tool. Do not bypass license or manifest validation. See the [Bitfocus developer documentation](https://companion.free/for-developers/module-development/module-setup/) for local module and release instructions.

The public tests use loopback-only simulated peers and temporary local files. Run on Linux if your OS does not bind secondary 127.0.0.x loopback addresses. They do not connect to a physical mixer. Raw console captures and private scene fixtures are intentionally excluded. See [validation notes](docs/VALIDATION.md) for scope and remaining checks.

## Data and reporting issues

Scene backups and persistent connection diagnostics are stored locally in the Companion user's home directory (`~/.gld80-scene-backups/` and `~/.gld80-diagnostics/DEV182/`). They may contain show data, channel labels, network addresses or packet payloads. Do not post them publicly without reviewing and redacting. Report issues through GitHub with Companion/module/firmware versions, symptoms and sanitized log excerpts. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT; see [LICENSE](LICENSE). Built using Bitfocus's Companion module framework. Allen & Heath and GLD are identifiers of the compatible product; no affiliation or endorsement is implied.
