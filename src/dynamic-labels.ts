// Companion resolves variables in the feedback option before calling the module.
// No network calls, timers, or module-side variable expansion.
export function normalizeVariableTemplate(value: unknown): string {
	return typeof value === 'string' ? value.trim().slice(0, 512) : ''
}
export function resolvedSceneLabel(value: unknown, fallback: string): string {
	const clean =
		typeof value === 'string'
			? value
					// eslint-disable-next-line no-control-regex -- Reject or sanitize control bytes from mixer data and labels.
					.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
					.replace(/\s+/g, ' ')
					.trim()
			: ''
	if (!clean || clean.includes('$(') || /^(?:undefined|null|\$NA|\[object Object\])$/i.test(clean)) return fallback
	return Array.from(clean).slice(0, 24).join('') || fallback
}
