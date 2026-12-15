# Contributing

Please open an issue before proposing new undocumented protocol operations. Include the module, Companion and console firmware versions, operating system, expected behavior and sanitized logs. Never publish raw console show files, backups, packet captures or credentials without consent. Use disposable scenes, back up the Show, and isolate audio outputs when testing physical writes.

Run `yarn build`, `yarn test` and `yarn check` before submitting changes. Keep stable action, feedback, configuration and preset IDs unless a migration is provided. Preserve bounded recovery, heartbeat supervision, unknown-state gating, backup verification and the no-retry rule for scene writes. Add synthetic tests for regressions. Document unverified hardware or protocol assumptions explicitly.

Use the MIT license for contributions. Do not include third-party proprietary binaries, GLD Editor assets, or private console recordings. See Bitfocus's module release and licensing documentation for the official review process.
