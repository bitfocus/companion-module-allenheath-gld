// Stable service-slot IDs. Settings are per Companion connection, not hardcoded into button actions.
export const SERVICE_SLOTS = [
	{
		id: 'walkIn',
		label: 'SCENE 1',
	},
	{
		id: 'song1',
		label: 'SCENE 2',
	},
	{
		id: 'song2',
		label: 'SCENE 3',
	},
	{
		id: 'song3',
		label: 'SCENE 4',
	},
	{
		id: 'hosting',
		label: 'SCENE 5',
	},
	{
		id: 'message',
		label: 'SCENE 6',
	},
	{
		id: 'endHost',
		label: 'SCENE 7',
	},
	{
		id: 'walkOut',
		label: 'SCENE 8',
	},
	{
		id: 'extra1',
		label: 'SCENE 9',
	},
	{
		id: 'extra2',
		label: 'SCENE 10',
	},
] as const
export type ServiceSlotId = (typeof SERVICE_SLOTS)[number]['id']
export function serviceSlotLabel(config: unknown, slot: ServiceSlotId): string {
	const fallback = SERVICE_SLOTS.find((s) => s.id === slot)?.label ?? 'SCENE'
	const raw = (config as Record<string, unknown> | undefined)?.[`service_label_${slot}`]
	if (typeof raw !== 'string') return fallback
	const clean = raw
		// eslint-disable-next-line no-control-regex -- Reject or sanitize control bytes from mixer data and labels.
		.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
	return Array.from(clean).slice(0, 24).join('') || fallback
}
export function validServiceScene(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 500
}

/** Movement invalidates a sequential snapshot, never its post-write verification. */
export function createStoreMovementGuard(
	enabled: boolean,
	revision: () => number,
	connectionValid: () => boolean,
): { valid: () => boolean; beginUpload: () => void; movementInvalidated: () => boolean } {
	const initial = revision()
	let started = false
	return {
		valid: () => connectionValid() && (!enabled || started || revision() === initial),
		beginUpload: () => {
			started = true
		},
		movementInvalidated: () => enabled && !started && revision() !== initial,
	}
}
