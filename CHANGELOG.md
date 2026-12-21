# Changelog

## 0.1.200 — Public review update

- Remove filesystem permissions, local locks, state files, packet logs, disk backups and pending-write files. Use Companion logs and per-host state inside each module instance.
- Keep one bounded Undo batch in memory. Stop on uncertain uploads and require independent readback. Restarting clears this state. Inspect interrupted edits on the console before restarting.
- Remove internal actions, archived controls, two audit presets, the experimental standalone template writer and the file-based restore action. The 28 public actions include Smart Scene controls, protected partial Store, Copy, Crossfade and Undo.
- Test per-instance isolation and a simulated copy with file writes denied. Update operator guidance.

## 0.1.199

- Correct lint and TypeScript return annotations for the public preview.

## 0.1.198 — Public review and reliability update

- Safely recover a classified idle AH-Net peer closure after stable MIDI and the full session guard; preserve hard latches and pending-write protection.
- Keep the read scheduler armed across busy operations; identify queued or disabled synchronization and retain the last full-sync coverage.
- Retain validated same-host input names through recall and reconnect; publish a neutral verified channel catalog with capture time. An invalid DCA name cannot discard verified inputs.
- Extend synthetic regressions to simulated power cycles, durable recovery gates, recalls, name retention and interrupted uploads.
- Incorporates all Bitfocus review changes below; keeps public defaults neutral and experimental crossfade options opt-in.

## 0.1.195 — Bitfocus review revisions

- Retry unsuccessful MIDI connections indefinitely with capped 60-second backoff. Preserve established-session circuit breakers and write protection.
- Explain scheduled retries, stopped reconnects and recovery steps in Companion connection status.
- Remove local Companion HTTP API polling. Smart scene feedback uses native variable-enabled text input; migrate existing literal-slot feedbacks using a Companion upgrade script. Static labels remain stable during scene edits.

## 0.1.194 — Public preview

- Includes persistent AH-Net TCP/UDP heartbeat with MIDI controls, live state, names and guarded recovery.
- Saved-scene recall, multi-destination Copy, partial Store and protected Undo; native saved-scene crossfade editing.
- Timer icon, duration presets and custom ±0.5 s draft editor. Additional presets and custom encoding are opt-in pending physical validation.
- Neutral numbered scene slots, no default mixer address or output routing, optional variable-based labels.
- Updated preset categories, in-app setup and operator guidance, public synthetic test suite.
- Preserves existing action, feedback, preset and configuration IDs; no transport or protected-transfer redesign.

See README and docs/VALIDATION.md for limitations and release checks.
