# GLD-80 — Companion module (0.1.200)

## Connection

Enter the console IP, MIDI TCP port **51325** and configured MIDI channel. AH-Net TCP 51321 and UDP heartbeat are negotiated automatically. Keep **Enable live mixer state and scene operations** on for full operation. Keep normal synchronization options enabled, and enable partial Store if needed. Wired Ethernet is recommended.

The module has no default console IP. Scene slots default to disabled until assigned. Existing smart scene buttons retain their IDs. Remove any old development actions from custom buttons. Recall settling is 500 ms by default (increase for longer crossfades); this delays state refresh, not the recall command. Startup includes a stabilization period and one-time Store state preparation.

## Scene buttons

Assign scene numbers (1–500, 0 disables) and labels under Connection Settings. Dynamic labels are now configured on the placed smart scene button: Feedbacks → **Operation progress — direct text and bar** → **Dynamic label (optional, recall mode)**. Enter a Companion variable such as `$(connection:variable)`. The upgrade script migrates previous connection-level templates to existing smart buttons with literal slot selections. New presets can inherit legacy saved templates. If a custom button was not migrated, paste its template manually. Blank/unavailable values use the static label; scene-edit modes use static labels for clarity. The `service_*_label` variables now report static labels. Find **Smart Scene Slots** and **Scene Commands** under the scene workflow presets.

- **Recall:** press a scene slot. Green is the latest scene requested or reported, not independent confirmation of scene identity. No routine SYNCED suffix. Progress and exceptional warnings still appear.
- **Copy:** press Copy, choose a source, toggle one or more destinations, then confirm the yellow Copy button. Store cancels. Selection never recalls.
- **Store:** press Store Mixer, toggle destinations, then confirm yellow Store. Copy cancels. This captures 2,752 mapped parameters, not a native full GLD scene. Keep the mixer unchanged during Store. Existing scenes retain unmapped bytes and filters; blank Store requires a populated template outside the targets.
- **Undo:** press the matching verified Copy/Store/Crossfade result to arm, or the dedicated Undo action. Confirm within 20 seconds. Only verified, unchanged populated originals from the same session can be restored. Blank originals cannot be returned to blank by Undo.

Protected scenes and the configured Store template remain recallable and can be Copy sources, but cannot be overwritten. The module captures originals in memory and verifies each upload by reading it back. Never retry an unverified write without investigation.

## Mixer controls

Use input/DCA mute and ±1 dB presets or absolute/relative actions. Red = muted, green = unmuted, grey = unknown. Unknown state cannot authorize a blind toggle. Main/SUB require calibrated mix mappings (0 disables); verify mix numbers for your own console with audio outputs isolated.

Input and DCA names are read automatically when enabled. Use **Refresh Names** if needed. Names only affect labels; they do not alter routing.

## Health and troubleshooting

Optional **Utilities → GLD Health — Connection status** key displays live connection/readback status. Pressing it requests a read-only refresh. No routine manual Sync All is necessary. A healthy status is not proof of a successful scene recall or complete Store state.

- The module keeps one AH-Net TCP session with a negotiated UDP heartbeat. Normal scene/mixer operations have no per-operation cooldown. A new-session guard applies on reconnect in the same instance.
- Initial MIDI connection retries continue at 5/10/20/40/60 seconds (60-second cap). A first idle disconnect retries after 35 seconds. Active-operation loss, repeated loss or unverified writes disable automatic reconnect; the connection status explains why and how to recover. Inspect the console and any pending writes before disabling/re-enabling the connection.
- Red OFFLINE means MIDI is unavailable; AH-Net paused/degraded means protected communication needs attention. The physical console remains independent.
- Use the Companion log to inspect connection and verification failures.
- **RECOVERY WAIT:** a classified idle AH-Net peer closure can recover after 60 seconds of stable MIDI and the 35-second session guard. Other faults, repeat losses within five minutes and unclassified faults require inspection. No scene write or command is replayed.
- **ADMIN — Recover protected AH-Net connection** requires an inspected stable console, MIDI healthy for 60 seconds and explicit `RECOVER`. It cannot clear pending scene-write recovery.

## Session limits and recovery

Use one Companion connection per console. The module keeps the latest edit batch in memory for each host, with one original image per destination and a maximum of ten destinations. Starting another edit replaces Undo history. Reconnecting can invalidate Undo. Restarting the module clears Undo, cooldowns, fault flags and pending-write information. Separate instances do not share safety state.

**After an interrupted write**, stop editing and check every selected scene on the GLD against your saved Show. Check the Companion log for completed destinations. If necessary, restore from a known good Show with outputs isolated. A pending write blocks further scene writes and generic recovery in that instance. Only after inspection, restart the connection and wait for fresh mixer feedback. A restart cannot tell you whether the last upload succeeded. The module never repeats an interrupted upload automatically.

Legacy synchronization variables remain available; a custom key that embeds the old sync variable may need that reference removed manually. Standard smart scene buttons update automatically.

Test the normal workflow with a backed-up Show and isolated PA before live use. Developed on GLD-80 firmware 1.63 and Companion 5.1.4; other firmware and models are not validated. See the repository README and validation notes for details.

## Native scene crossfade

Place **SET CROSSFADE DURATION | Select scenes, preset or custom** from Scene Workflow / Scene Commands beside Store Mixer. Add all ten Smart Scene Slots in order, including unassigned slots, to expose all duration controls. Existing smart keys update automatically. The command has a matching timer icon in normal mode. Press it, toggle one or more populated unprotected scene slots (SET [scene label] CROSSFADE), then press the yellow SET FADE key. The first seven smart slot IDs become NONE, 1s, ~3s, ~5s, ~10s, 15s, 20s. Slot eight is CUSTOM, nine is inactive, ten is BACK.

In CUSTOM mode, slots one through five are minus 0.5s, the current draft duration, plus 0.5s, APPLY, and BACK. The draft starts at 5.0s, is bounded to 0–20s, and changes only in memory until APPLY. BACK returns to duration choices without dropping selected destinations or the draft. Copy/Store or the crossfade command cancel without writing; the selection timeout and disconnect/recall invalidation apply to custom mode too. Select a preset or press APPLY to update all chosen scenes; this never recalls them. Green FADE SET indicates byte-level verified readback, not an independent measurement of fade time. Press it to arm Undo, then press yellow CONFIRM UNDO. The dedicated Undo preset also works while the same-session verified journal is available. Failed batches stop; inspect the scenes/logs, and do not bypass pending-write protection.

Five captured values from firmware 1.63 establish None, ~3s, ~5s, ~10s and 20s. The original approximate presets remain byte-identical. The additional 1s/15s presets and custom half-second settings are disabled by default (gray OPT-IN keys). Enable experimental crossfade durations in Connection Settings only for validation. They use a provisional whole-seconds/high-byte plus hundredths/low-byte encoding; exact timing has not been proven. Verify 0.5s and 1.5s, 1s and 15s on a disposable populated scene with PA isolated before using these new values in production. If the GLD displays a different value, undo or restore the scene, disable the experimental option, and report it. Each destination is preflight-read, fingerprint-checked before write, copied in memory, and independently verified across all scene chunks and recall filter. Only the two metadata bytes are edited; the established protocol transfers the full image. The persistent transport and existing Copy/Store/Undo safeguards are unchanged.

The `gld_channel_catalog` variable contains the last verified 48 input names for the configured host. Check the timestamp and `gld_channel_names_status`; cached names are not live-state or routing verification.
