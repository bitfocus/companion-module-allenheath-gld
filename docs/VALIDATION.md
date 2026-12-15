# Validation scope

The development baseline was exercised on a GLD-80 with firmware 1.63 and Companion 5.1.4 for Copy, Store, scene recall and one/multi-scene crossfade changes. This is limited operational evidence, not an endurance test or certification. The exact public revision has not yet been physically tested. Other models, firmware and host versions are unvalidated.

The persistent TCP/UDP transport and protected scene transfer remain unchanged from the development baseline. The public revision removes fixed mixer addresses, requires explicit IPv4 configuration, adjusts presentation and adds an opt-in for unverified fade encodings. The five captured crossfade values (None, approximately 3, 5 and 10 seconds, and 20 seconds) are retained. Additional 1s/15s and custom durations are inferred encodings, not independently measured on hardware. Validate before live use.

## Local validation of 0.1.194

- Strict TypeScript compilation using local TypeScript 5.8.3, Node 22.16 and the bundled Companion base 2.1.3 passed. The exact Node 26 toolchain build remains to be performed.
- Manifest JSON schema validation using base 2.1.3 passed.
- Eight synthetic regression scripts passed, including configuration (no sockets until an IPv4 is supplied), button display and 52 action IDs, unknown-state gating, 38 seconds of idle heartbeat beyond the prior timeout, single-session read/write, interrupted write protection, real-timing startup and 2,752 mapped Store fields, multi-destination Copy/Store/Undo, and crossfade selection, experimental opt-in, custom adjustment, cancel, Undo and write mismatch recovery.
- Minor final documentation and label wording changes were followed by another successful strict compilation and manifest schema check.
- The full output is in [TEST-RESULTS.txt](TEST-RESULTS.txt). Tests bind only to loopback and use synthetic scene images, not a firmware emulator. They do not prove firmware stability or actual crossfade timing.

## Release gates

Generate and commit the real Yarn lockfile; run the official build, test, check and packaging tools on Node 26; verify the assigned repository and module ID. npm registry access was unavailable in the preparation environment. Do not substitute a fabricated lockfile. Verify the packaged module with a backed-up Show, isolated audio outputs and disposable scenes, including cold starts, connection recovery, all scene workflows and a complete rehearsal. Review custom crossfade values on the physical mixer. Submit the tag as a prerelease through Bitfocus. Do not claim crash immunity or universal GLD compatibility.

All raw captures, scene backups, captured fixtures, private test logs and bundled dependencies are excluded from the repository source.
