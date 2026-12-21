export type StoreBatchCallbacks = {
	active: (scene: number) => void
	captured: () => void
	stage: (phase: 'storing' | 'verifying') => void
	verified: (scene: number, wrote: boolean) => void
}
