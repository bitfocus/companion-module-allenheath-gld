import { fullSnapshotReadAllowed } from './full-snapshot.js'
export const NAME_TARGETS = [
	{ kind: 'input', name: 'Input Channel Name Colour Manager', count: 48 },
	{ kind: 'dca', name: 'DCA Channel Name Colour Manager', count: 16 },
] as const
export function channelNamePlan(): {
	name: 'Input Channel Name Colour Manager' | 'DCA Channel Name Colour Manager'
	fields: { parameter: number; width: number }[]
}[] {
	return NAME_TARGETS.map((t) => ({
		name: t.name,
		fields: Array.from({ length: t.count }, (_, i) => ({ parameter: 0x1000 + i, width: 9 })),
	}))
}
export function decodeChannelName(raw: Buffer | undefined): string {
	if (!raw || raw.length !== 9) throw new Error('Invalid name response width')
	const end = raw.indexOf(0)
	if (end < 0) throw new Error('Missing name terminator')
	// Bytes after the first NUL are unused and may contain arbitrary old name data.
	const text = new TextDecoder('utf-8', { fatal: true }).decode(raw.subarray(0, end))
	// eslint-disable-next-line no-control-regex -- Reject or sanitize control bytes from mixer data and labels.
	if (/[\u0000-\u001f\u007f-\u009f]/.test(text)) throw new Error('Invalid name characters')
	return text
}
export function channelNameValues(
	values?: ReadonlyMap<string, ReadonlyMap<number, Buffer>>,
	inputsOnly = false,
): Record<string, string> {
	const result: Record<string, string> = {}
	for (const t of NAME_TARGETS.filter((t) => !inputsOnly || t.kind === 'input'))
		for (let i = 1; i <= t.count; i++) {
			const key = `${t.kind}_${i}`,
				p = 0x1000 + i - 1
			if (!fullSnapshotReadAllowed(t.name, p, 9)) throw new Error('Name mapping not allowlisted')
			let name = ''
			if (values) {
				try {
					name = decodeChannelName(values.get(t.name)?.get(p))
				} catch (e) {
					throw new Error(`${t.kind} ${i}: ${String(e)}`, { cause: e })
				}
			}
			result[`${key}_name`] = name
			result[`${key}_label`] =
				name.trim() && name.trim() !== String(i) ? name : `${t.kind === 'input' ? 'CH' : 'DCA'} ${i}`
		}
	return result
}

// Integrations consume only an already-validated name snapshot. No protocol or I/O.
export const CHANNEL_CATALOG_UNAVAILABLE = JSON.stringify({ schema: 0, status: 'not_ready' })
export function channelCatalog(
	host: string | undefined,
	status: string,
	values?: Readonly<Record<string, string>>,
	capturedAt = Date.now() / 1000,
): string {
	if (
		(status !== '64/64 READ' && status !== '48/48 INPUTS READ') ||
		!values ||
		!host ||
		!Number.isFinite(capturedAt) ||
		capturedAt <= 0
	)
		return CHANNEL_CATALOG_UNAVAILABLE
	const channels: { number: number; name: string }[] = []
	for (let number = 1; number <= 48; number++) {
		const name = values[`input_${number}_name`]
		// Empty is a valid decoded mixer name; missing values are not.
		// eslint-disable-next-line no-control-regex -- Reject or sanitize control bytes from mixer data and labels.
		if (typeof name !== 'string' || name.length > 128 || /[\u0000-\u001f\u007f-\u009f]/.test(name))
			return CHANNEL_CATALOG_UNAVAILABLE
		channels.push({ number, name })
	}
	// Deliberately omit patch: this module's names are not Dante output assignments.
	return JSON.stringify({ schema: 1, host, captured_at: capturedAt, channels })
}
