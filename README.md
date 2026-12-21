# Allen & Heath GLD-80 for Bitfocus Companion

A community-developed control module for the Allen & Heath GLD-80 digital mixing console. Control scenes, faders, mutes and DCAs from Companion and Stream Deck, with an optional configurable scene-slot workflow and live feedback.

**Public preview 0.1.200.** This revision has been tested with a simulated mixer. Earlier development builds were exercised with a GLD-80 on firmware 1.63 and Companion 5.1.4. Other GLD models, firmware and host/runtime combinations have not been validated. This is not an official Allen & Heath product. The AH-Net implementation is based on observed protocol behavior, not an officially supported public API.

## Features

- Scene recall and active-scene indication; configurable scene slots and dynamic labels from Companion variables.
- Input and DCA fader and mute controls; absolute and relative levels, live feedback and channel names.
- Configurable Main/SUB mix control (disabled until mapped).
- Saved-scene Copy, including multiple destinations and empty slots.
- Partial Store Mixer, including multiple destinations and empty slots with a compatible template.
- Native saved-scene crossfade editing for one or multiple populated scenes; five captured presets plus opt-in additional presets and custom half-second editing.
- Verified Undo for populated originals, protected slots and in-memory interrupted-write protection.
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
- Within a running instance, a 35-second guard applies after AH-Net disconnects. Serious faults may require explicit recovery after inspecting the console. Inspect the mixer before attempting recovery.

Use one Companion connection per console. The module keeps the latest edit batch in memory for each host, with one original image per destination and a maximum of ten destinations. Starting another edit replaces Undo history. Reconnecting can invalidate Undo. Restarting the module clears Undo, cooldowns, fault flags and pending-write information. Separate instances do not share safety state.

**After an interrupted write**, stop editing and check every selected scene on the GLD against your saved Show. Check the Companion log for completed destinations. If necessary, restore from a known good Show with outputs isolated. A pending write blocks further scene writes and generic recovery in that instance. Only after inspection, restart the connection and wait for fresh mixer feedback. A restart cannot tell you whether the last upload succeeded. The module never repeats an interrupted upload automatically.

## Dynamic scene labels and reconnection

In a placed Smart Scene Slot button, open Feedbacks → **Operation progress — direct text and bar** → **Dynamic label (optional, recall mode)**. Enter a Companion variable (for example `$(connection:variable)`) or literal text. Companion resolves and tracks the variable; the module does not call Companion’s HTTP API. Blank or unavailable values fall back to the static connection label. During Copy, Store and Crossfade, the configured static slot name is used. Scene assignments never depend on a label. The upgrade script migrates old connection-level templates into existing smart button feedbacks when the slot is a literal selection; newly placed presets can inherit legacy saved templates. If a custom/expression-based button was not migrated, paste its old template manually. The `service_*_label` variables now report static labels; use the original source variable directly for a live title.

When a mixer is powered off, MIDI connection attempts continue with 5/10/20/40/60-second backoff, capped at 60 seconds. A first idle established-session loss schedules a 35-second retry. An established AH-Net session closed by an idle peer FIN can recover automatically after MIDI has been stable for at least 60 seconds, followed by a fresh 35-second session guard. Only one classified idle recovery is allowed within five minutes; a repeated loss, heartbeat/protocol fault or interruption during an operation retains the circuit breaker. Status messages distinguish retrying from reconnect disabled and explain recovery.

### Verified input catalog

The variable `gld_channel_catalog` exposes JSON with schema 1, mixer host, capture timestamp (Unix seconds) and 48 input channel numbers/names after a successful validated read. Before the first successful read it reports schema 0 / not_ready. The last verified same-host snapshot is retained across recall, refresh and temporary loss within the running module instance. Check `gld_channel_names_status` and the capture timestamp to distinguish a fresh read from cached metadata. A host change clears the cache; this variable contains names, not Dante patch assignments, and never authorizes mixer commands. An invalid DCA response does not discard successfully validated input names.

## Building locally

Prerequisites: Git, Node.js 26.5 or newer within the Node 26 series, and Yarn 4 (see the `packageManager` field). From the repository root:

```sh
corepack enable
yarn install --immutable
yarn build
yarn lint
yarn test
yarn check
yarn package
```

`yarn package` invokes Bitfocus's packaging tool. Do not bypass license or manifest validation. See the [Bitfocus developer documentation](https://companion.free/for-developers/module-development/module-setup/) for local module and release instructions.

The public tests use loopback-only simulated peers and temporary local files. They do not connect to a physical mixer. Raw console captures and private scene fixtures are intentionally excluded. See [validation notes](docs/VALIDATION.md) for scope and remaining checks.

## Data and reporting issues

This version uses Companion logging only. It does not access older versions’ local files. Review logs for channel names, network details and show data before sharing. Report issues through GitHub with Companion/module/firmware versions, symptoms and sanitized log excerpts. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT; see [LICENSE](LICENSE). Built using Bitfocus's Companion module framework. Allen & Heath and GLD are identifiers of the compatible product; no affiliation or endorsement is implied.
