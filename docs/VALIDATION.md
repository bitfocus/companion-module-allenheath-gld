# Validation for 0.1.200

The test suite uses synthetic TCP and UDP peers on loopback. Run `yarn install --immutable`, `yarn build`, `yarn lint`, `yarn test`, `yarn check` and `yarn package` using Node 26 and the pinned Yarn release. Allow several minutes for real heartbeat and cooldown timers. Leave local TCP port 51321 free.

## Review coverage

- `review-session` runs under Node permissions with project reads and network access, without file writes. It exercises a verified upload, host and instance isolation, ownership, original image copies, a ten-destination limit, cooldown and fresh instance state.
- `dev190-polish` checks all 28 registered actions, key labels and preset references. `review-labels` exercises native variable feedback and upgrade behavior.
- `dev189-write-faults` interrupts uploads and injects a verification mismatch. Each scenario checks for one upload, preserved in-memory original, blocked retry and no automatic reconnect.
- `dev189-ui` exercises multi-scene Copy, Undo and partial Store. `dev193-fade` checks crossfade editing, opt-in custom durations, cancellation, preflight and verification.
- Reconnect, power cycle and recall tests cover late startup, idle loss, cooldown, recovery limits, channel metadata and hard faults.

## Hardware validation still required

Earlier development builds were exercised on a GLD-80 running firmware 1.63 with Companion 5.1.4. This release has no physical console sign-off. Back up the Show, isolate outputs and use disposable scenes. Check startup in both orders, a normal idle power cycle, catalog refresh and recalled feedback. Verify Copy, partial Store, Crossfade and Undo directly on the console. Compare recall filters and unmapped settings. Check additional crossfade durations on hardware before enabling them for live use. Avoid deliberate disconnects during real writes.
