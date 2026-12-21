import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const tests = [
	'public-config',
	'review-session',
	'catalog-metadata',
	'review-reconnect',
	'review-labels',
	'dev190-polish',
	'dev188-state',
	'dev189-persistent',
	'dev189-recovery',
	'dev189-write-faults',
	'dev189-ui',
	'dev193-fade',
	'dev196-recall-catalog',
	'dev197-power-cycle',
	'dev197-recovery-gates',
]
for (const name of tests) {
	console.log(`\n--- ${name} ---`)
	const result = spawnSync(
		process.execPath,
		[
			...(name === 'review-session' ? ['--permission', '--allow-fs-read=.', '--allow-net'] : []),
			fileURLToPath(new URL(`${name}.mjs`, import.meta.url)),
		],
		{
			stdio: 'inherit',
			timeout: 120000,
		},
	)
	if (result.error || result.status !== 0) throw new Error(`Failed ${name}: ${result.error ?? result.status}`)
}
console.log(`PASS ${tests.length} public test scripts`)
