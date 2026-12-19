import { resolvedSceneLabel } from './dynamic-labels.js'
import { SERVICE_SLOTS, serviceSlotLabel } from './service-layout.js'
import type ModuleInstance from './main.js'
export type FeedbacksSchema = {
	channel_display: { type: 'advanced'; options: { kind: string; index: number; role: string } }
	scene_undo_state: { type: 'advanced'; options: Record<string, never> }
	mixer_health: { type: 'advanced'; options: Record<string, never> }
	mixer_offline: { type: 'boolean'; options: Record<string, never> }
	operation_progress: { type: 'advanced'; options: { role: string; slot: string; dynamicLabel?: string } }
	mute_state: { type: 'boolean'; options: { kind: string; index: number; state: string } }
	scene_active: { type: 'boolean'; options: { scene: number } }
	scene_requested: { type: 'boolean'; options: { scene: number } }
	scene_unverified: { type: 'boolean'; options: { scene: number } }
	service_store_select: { type: 'boolean'; options: { slot: string } }
	service_store_confirm: { type: 'boolean'; options: { slot: string } }
	service_store_locked: { type: 'boolean'; options: Record<string, never> }
	service_store_target: { type: 'boolean'; options: { slot: string; phase: string } }
	service_store_control_select: { type: 'boolean'; options: Record<string, never> }
	service_store_control_confirm: { type: 'boolean'; options: Record<string, never> }
	service_store_phase: { type: 'boolean'; options: { phase: string } }
	service_button_source: { type: 'boolean'; options: { slot: string } }
	service_button_destination: { type: 'boolean'; options: { slot: string } }
	service_button_ready: { type: 'boolean'; options: { slot: string } }
	service_button_recall: { type: 'boolean'; options: Record<string, never> }
	service_button_active: { type: 'boolean'; options: { slot: string } }
	service_mode_source: { type: 'boolean'; options: Record<string, never> }
	service_mode_destination: { type: 'boolean'; options: Record<string, never> }
	service_mode_ready: { type: 'boolean'; options: Record<string, never> }
	service_copy_source_selected: { type: 'boolean'; options: { slot: string } }
	service_copy_destination_selected: { type: 'boolean'; options: { slot: string } }
	service_copy_armed: { type: 'boolean'; options: Record<string, never> }
	service_copy_running: { type: 'boolean'; options: Record<string, never> }
	service_copy_verified: { type: 'boolean'; options: Record<string, never> }
	service_copy_failed: { type: 'boolean'; options: Record<string, never> }
	scene_copy_running: { type: 'boolean'; options: { destination: number } }
	scene_copy_verified: { type: 'boolean'; options: { destination: number } }
	scene_copy_failed: { type: 'boolean'; options: { destination: number } }
}
// Small RGB strip drawn at the bottom of the key; no external image dependency.
export function progressBar(
	image: { width: number; height: number } | undefined,
	percent: number,
):
	| { imageBuffer?: undefined; imageBufferEncoding?: undefined; imageBufferPosition?: undefined }
	| {
			imageBuffer: string
			imageBufferEncoding: { pixelFormat: 'RGB' }
			imageBufferPosition: { x: number; y: number; width: number; height: number }
	  } {
	if (!image || !Number.isFinite(percent) || image.width < 16 || image.height < 16) return {}
	const width = Math.floor(image.width * 0.8),
		height = Math.max(3, Math.floor(image.height * 0.065))
	const data = Buffer.alloc(width * height * 3)
	const fill = Math.round((width * Math.max(0, Math.min(100, percent))) / 100)
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const i = (y * width + x) * 3
			const v = x < fill ? 255 : 65
			data.fill(v, i, i + 3)
		}
	return {
		imageBuffer: data.toString('base64'),
		imageBufferEncoding: { pixelFormat: 'RGB' as const },
		imageBufferPosition: { x: Math.floor((image.width - width) / 2), y: image.height - height - 4, width, height },
	}
}
// Keep confirmation labels compact; individual destination keys always show the exact scene number.
function targetList(targets: number[]): string {
	return targets.length
		? targets
				.slice(0, 3)
				.map((n) => `#${n}`)
				.join(' ') + (targets.length > 3 ? ` +${targets.length - 3}` : '')
		: '—'
}
// Native RGB icon, independent of installed fonts. Only used on idle command keys,
// leaving the existing operation progress image and warning states untouched.
export function commandIcon(
	image: { width: number; height: number } | undefined,
	role: 'copy' | 'store' | 'fade',
	bg: number,
):
	| { imageBuffer?: undefined; imageBufferEncoding?: undefined; imageBufferPosition?: undefined }
	| {
			imageBuffer: string
			imageBufferEncoding: { pixelFormat: 'RGB' }
			imageBufferPosition: { x: number; y: number; width: number; height: number }
	  } {
	if (!image || image.width < 32 || image.height < 32) return {}
	const size = Math.max(14, Math.floor(Math.min(image.width, image.height) * 0.32))
	const data = Buffer.alloc(size * size * 3)
	const rgb = [(bg >> 16) & 255, (bg >> 8) & 255, bg & 255]
	for (let y = 0; y < size; y++)
		for (let x = 0; x < size; x++) {
			const u = (x / (size - 1)) * 20,
				v = (y / (size - 1)) * 20
			const rect = (l: number, t: number, r: number, b: number) => u >= l && u <= r && v >= t && v <= b
			const outline = (l: number, t: number, r: number, b: number) =>
				rect(l, t, r, b) && !rect(l + 1.8, t + 1.8, r - 1.8, b - 1.8)
			const radius = Math.hypot(u - 10, v - 11.5)
			const timer =
				(radius >= 6.1 && radius <= 8.1) ||
				rect(8, 0, 12, 2) ||
				rect(9.1, 2, 10.9, 4) ||
				rect(15.5, 3.2, 17.5, 5.2) ||
				rect(9.1, 6.2, 10.9, 12.3) ||
				rect(9.5, 10.8, 13.8, 12.5)
			const on =
				role === 'fade'
					? timer
					: role === 'copy'
						? outline(6, 6, 19, 19) || ((u < 6 || v < 6) && outline(1, 1, 14, 14))
						: outline(1, 1, 19, 19) || outline(5, 1, 15, 8) || outline(5, 11, 15, 19) || rect(12, 3, 13.5, 6)
			const i = (y * size + x) * 3
			for (let c = 0; c < 3; c++) data[i + c] = on ? 255 : rgb[c]
		}
	return {
		imageBuffer: data.toString('base64'),
		imageBufferEncoding: { pixelFormat: 'RGB' as const },
		imageBufferPosition: { x: Math.floor((image.width - size) / 2), y: 1, width: size, height: size },
	}
}
export function UpdateFeedbacks(self: ModuleInstance): void {
	const slots = [
		{
			type: 'dropdown' as const,
			id: 'slot' as const,
			label: 'Scene slot',
			default: 'walkIn',
			choices: SERVICE_SLOTS.map((x) => ({ id: x.id, label: serviceSlotLabel(self.config, x.id) })),
		},
	]
	const phases = {
		type: 'dropdown' as const,
		id: 'phase' as const,
		label: 'Store status',
		default: 'reading',
		choices: ['reading', 'storing', 'verifying', 'stored', 'failed'].map((id) => ({ id, label: id })),
	}
	self.setFeedbackDefinitions({
		channel_display: {
			type: 'advanced',
			name: 'Channel — Live name and control display',
			affectedProperties: ['text'],
			options: [
				{
					type: 'dropdown',
					id: 'kind',
					label: 'Control',
					default: 'input',
					choices: [
						{ id: 'input', label: 'Input' },
						{ id: 'dca', label: 'DCA' },
					],
				},
				{ type: 'number', id: 'index', label: 'Channel number', default: 1, min: 1, max: 48 },
				{
					type: 'dropdown',
					id: 'role',
					label: 'Display',
					default: 'mute',
					choices: [
						{ id: 'mute', label: 'Mute status' },
						{ id: 'up', label: 'Raise 1 dB' },
						{ id: 'down', label: 'Lower 1 dB' },
						{ id: 'refresh', label: 'Name refresh status' },
					],
				},
			],
			callback: (e) => {
				const { kind, index, role } = e.options
				if (role === 'refresh') return { text: `REFRESH NAMES\n${self.getChannelNamesStatus()}` }
				if (
					(kind !== 'input' && kind !== 'dca') ||
					!Number.isInteger(index) ||
					index < 1 ||
					index > (kind === 'input' ? 48 : 16)
				)
					return {}
				const label = self.getChannelDisplayLabel(kind, index)
				const mute = self.getMuteState(kind, index)
				return {
					text: `${label}\n${role === 'up' ? '+1 dB' : role === 'down' ? '-1 dB' : mute === undefined ? 'SYNC?' : mute ? 'MUTED' : 'LIVE'}`,
				}
			},
		},
		scene_undo_state: {
			type: 'advanced',
			name: 'Scene — Undo availability / confirmation / result',
			affectedProperties: ['text', 'bgcolor', 'color'],
			options: [],
			callback: () => {
				const u = self.getUndoState()
				return { text: u.text, bgcolor: u.bgcolor, color: u.color }
			},
		},
		mixer_health: {
			type: 'advanced',
			name: 'GLD — Connection and mixer health',
			affectedProperties: ['text', 'bgcolor', 'color'],
			options: [],
			callback: () => {
				const h = self.getMixerHealth()
				return { text: `${h.title}\n${h.detail}`, bgcolor: h.color, color: 0xffffff }
			},
		},
		mixer_offline: {
			type: 'boolean',
			name: 'GLD — Mixer offline',
			description: 'MIDI TCP connection unavailable. Does not imply continuous AH-Net health while connected.',
			defaultStyle: { bgcolor: 0x96333b, color: 0xffffff },
			options: [],
			callback: () => !self.isMixerOnline(),
		},
		operation_progress: {
			type: 'advanced',
			name: 'Operation progress — direct text and bar',
			affectedProperties: ['text', 'imageBuffer', 'bgcolor', 'color', 'alignment', 'size'],
			options: [
				{
					type: 'dropdown',
					id: 'role',
					label: 'Button role',
					default: 'store',
					choices: [
						{ id: 'store', label: 'Store Mixer' },
						{ id: 'fade', label: 'Set Crossfade Duration' },
						{ id: 'copy', label: 'Copy Scene' },
						{ id: 'slot', label: 'Scene slot' },
						{ id: 'sync', label: 'Sync All' },
						{ id: 'test', label: 'Display test (read only)' },
					],
				},
				{
					type: 'dropdown',
					id: 'slot',
					label: 'Scene slot',
					default: 'walkIn',
					choices: SERVICE_SLOTS.map((x) => ({ id: x.id, label: serviceSlotLabel(self.config, x.id) })),
				},
				{
					type: 'textinput',
					id: 'dynamicLabel',
					label: 'Dynamic label (optional, recall mode)',
					default: '',
					useVariables: true,
				},
			],
			callback: (e) => {
				const role = String(e.options.role),
					slot = SERVICE_SLOTS.find((x) => x.id === String(e.options.slot))
				const phase = self.getServiceStorePhase()
				const mode = self.getServiceMode()
				const fade = self.getFadeButtonStyle?.(role, slot?.id)
				if (fade) {
					if (role === 'fade' && mode === 'recall' && fade.text === 'SET CROSSFADE\nDURATION')
						return {
							...fade,
							text: 'SET\nCROSSFADE\nDURATION',
							alignment: 'center:bottom',
							size:
								e.image && e.image.height >= 32
									? Math.max(6, Math.floor(Math.min(e.image.width, e.image.height) * 0.16))
									: 'auto',
							...commandIcon(e.image, 'fade', fade.bgcolor),
						}
					return { ...fade, alignment: 'center:center', size: 'auto' }
				}
				const number = slot ? self.getServiceScene(slot.id) : 0
				const staticLabel = slot ? serviceSlotLabel(self.config, slot.id) : 'SCENE'
				const label =
					role === 'slot' && mode === 'recall' ? resolvedSceneLabel(e.options.dynamicLabel, staticLabel) : staticLabel
				const slotTitle = slot && mode !== 'recall' ? `${label}\n#${number || '—'}` : label
				if (
					role !== 'test' &&
					typeof self.isMixerOnline === 'function' &&
					!self.isMixerOnline() &&
					mode !== 'store_failed' &&
					mode !== 'copy_failed' &&
					!['reading', 'storing', 'verifying'].includes(phase) &&
					self.getCopyStatus().status !== 'running'
				)
					return {
						text: `${role === 'slot' ? slotTitle : role === 'copy' ? 'COPY' : role === 'store' ? 'STORE' : 'SYNC'}\nOFFLINE`,
						bgcolor: 0x96333b,
						color: 0xffffff,
					}
				if ((role === 'copy' || role === 'store') && self.sceneWritesPaused())
					return { text: role.toUpperCase() + '\nPAUSED', bgcolor: 0x383838, color: 0xbababa }
				if (role === 'sync' && !self.config.protectedReadback)
					return { text: 'SYNC\nOFF', bgcolor: 0x383838, color: 0xbababa }
				if (role === 'copy' || role === 'store') {
					const undo = self.getIntegratedUndo?.(role)
					if (undo) return { ...undo, alignment: 'center:center', size: 'auto' }
				}
				if (role === 'test') return { text: 'BAR TEST\n50%\n ', ...progressBar(e.image, 50) }
				// Unassigned slots cannot participate in selection; use existing advanced feedback ID.
				if (
					role === 'slot' &&
					slot &&
					['copy_source', 'copy_destination', 'copy_ready', 'store_select', 'store_confirm'].includes(mode) &&
					!self.getServiceScene(slot.id)
				)
					return { text: `NOT SET\n${slotTitle}`, bgcolor: 0x383838, color: 0xbababa }
				const copy = self.getCopyStatus(),
					batch = self.getCopyBatchState()
				const source = self.getSelectedCopyScene('source') || copy.source
				const selectedMode = ['copy_source', 'copy_destination', 'copy_ready'].includes(mode)
				const slotScene = slot ? self.getServiceScene(slot.id) : 0
				if (
					role === 'slot' &&
					slot &&
					typeof self.isSceneProtected === 'function' &&
					self.isSceneProtected(slotScene) &&
					(['store_select', 'store_confirm'].includes(mode) ||
						(['copy_destination', 'copy_ready'].includes(mode) && slotScene !== self.getSelectedCopyScene('source'))) &&
					copy.status !== 'running'
				)
					return {
						text: `${Number(self.config.blankStoreTemplate ?? 0) === slotScene ? 'TEMPLATE' : 'PROTECTED'}\n${slotTitle}`,
						bgcolor: 0x383838,
						color: 0xffffff,
					}
				if (role === 'store' && selectedMode && copy.status !== 'running')
					return { text: 'CANCEL\nCOPY', bgcolor: 0xa62a35, color: 0xffffff }
				if (role === 'store' && mode === 'copy_failed')
					return { text: 'CANCEL\nACKNOWLEDGE', bgcolor: 0xa62a35, color: 0xffffff }
				if (role === 'store' && copy.status === 'running' && mode === 'copy_ready')
					return { text: 'PLEASE\nWAIT', bgcolor: 0x465160, color: 0xffffff }
				if (role === 'copy' && selectedMode && copy.status !== 'running')
					return mode === 'copy_ready'
						? { text: `CONFIRM COPY\n#${source} →\n${targetList(batch.targets)}`, bgcolor: 0xffd43b, color: 0x171717 }
						: {
								text: mode === 'copy_source' ? 'CANCEL COPY\nCHOOSE SOURCE' : `CANCEL COPY\nFROM #${source}`,
								bgcolor: 0xa62a35,
								color: 0xffffff,
							}
				const stores = self.getStoreBatchState()
				if (['store_select', 'store_confirm'].includes(mode)) {
					if (role === 'copy') return { text: 'CANCEL\nSTORE', bgcolor: 0xa62a35, color: 0xffffff }
					if (role === 'store')
						return mode === 'store_confirm'
							? { text: `CONFIRM STORE\n${targetList(stores.targets)}`, bgcolor: 0xffd43b, color: 0x171717 }
							: { text: 'CANCEL\nSTORE', bgcolor: 0xa62a35, color: 0xffffff }
					if (role === 'slot' && slot)
						return stores.targets.includes(slotScene)
							? { text: `SELECTED\n${slotTitle}`, bgcolor: 0xffd43b, color: 0x171717 }
							: { text: `STORE TO\n${slotTitle}`, bgcolor: 0x7041a3, color: 0xffffff }
				}
				if (mode === 'store_running') {
					if (role === 'copy') return { text: 'PLEASE\nWAIT', bgcolor: 0x465160, color: 0xffffff }
					const n = stores.targets.length,
						done = stores.verified.length
					const reading = phase === 'reading',
						label = reading ? `READ ${self.getStoreProgress()}%` : phase.toUpperCase()
					const pct = reading
						? Math.floor(self.getStoreProgress() * 0.65)
						: Math.min(99, 65 + Math.floor((35 * (done + (phase === 'verifying' ? 0.7 : 0.2))) / Math.max(n, 1)))
					if (role === 'store')
						return {
							text: `${label}\n${reading ? targetList(stores.targets) : `TO #${stores.active || '—'}`}\n${done}/${n} VERIFIED\n `,
							bgcolor: 0x7041a3,
							color: 0xffffff,
							...progressBar(e.image, pct),
						}
					if (role === 'slot' && slot) {
						if (stores.verified.includes(slotScene))
							return { text: `STORED\n${slotTitle}`, bgcolor: 0x247449, color: 0xffffff }
						if (stores.targets.includes(slotScene) && reading)
							return { text: `READING\n${slotTitle}`, bgcolor: 0x7041a3, color: 0xffffff }
						if (slotScene && slotScene === stores.active)
							return { text: `${label}\n${slotTitle}`, bgcolor: 0x7041a3, color: 0xffffff }
						return {
							text: `${stores.targets.includes(slotScene) ? 'QUEUED' : 'WAIT'}\n${slotTitle}`,
							bgcolor: 0x465160,
							color: 0xffffff,
						}
					}
				}
				if (mode === 'store_failed') {
					if (role === 'copy') return { text: 'CANCEL\nACKNOWLEDGE', bgcolor: 0xa62a35, color: 0xffffff }
					if (role === 'store')
						return {
							text:
								self.getStoreFailureNoWrite() && self.getStoreMovementDetected()
									? 'MIXER MOVED\nNO WRITE'
									: `STORE STOPPED\n#${stores.failed || stores.active || '—'} · ${stores.verified.length}/${stores.targets.length}\n${self.getStoreFailureNoWrite() ? 'NO WRITE' : 'CHECK'}`,
							bgcolor: 0x8a3033,
							color: 0xffffff,
						}
					if (role === 'slot' && slot) {
						if (stores.verified.includes(slotScene))
							return { text: `STORED\n${slotTitle}`, bgcolor: 0x247449, color: 0xffffff }
						if (slotScene && slotScene === stores.failed)
							return {
								text: `${self.getStoreFailureNoWrite() ? 'NO WRITE' : 'CHECK'}\n${slotTitle}`,
								bgcolor: 0x8a3033,
								color: 0xffffff,
							}
						return {
							text: `${stores.targets.includes(slotScene) ? 'NOT STORED' : 'WAIT'}\n${slotTitle}`,
							bgcolor: 0x465160,
							color: 0xffffff,
						}
					}
				}
				if (mode === 'recall' && role === 'store' && phase === 'stored' && stores.verified.length)
					return {
						text: self.getStoreNoChanges()
							? `NO CHANGES\n${targetList(stores.verified)}`
							: `STORED\n${targetList(stores.verified)}\nVERIFIED`,
						bgcolor: 0x247449,
						color: 0xffffff,
					}
				if (role === 'slot' && slot && ['copy_destination', 'copy_ready'].includes(mode) && copy.status !== 'running') {
					if (slotScene === self.getSelectedCopyScene('source'))
						return { text: `SOURCE\n${slotTitle}`, bgcolor: 0x245e91, color: 0xffffff }
					if (batch.targets.includes(slotScene))
						return { text: `SELECTED\n${slotTitle}`, bgcolor: 0xffd43b, color: 0x171717 }
				}
				if (mode === 'copy_failed' && role === 'slot' && slot) {
					if (batch.verified.includes(slotScene))
						return { text: `COPIED\n${slotTitle}`, bgcolor: 0x247449, color: 0xffffff }
					if (slotScene && slotScene === batch.failed)
						return { text: `CHECK\n${slotTitle}`, bgcolor: 0x8a3033, color: 0xffffff }
					return {
						text: `${batch.targets.includes(slotScene) ? 'NOT COPIED' : 'WAIT'}\n${slotTitle}`,
						bgcolor: 0x465160,
						color: 0xffffff,
					}
				}
				if (copy.status === 'running' && (role === 'copy' || (role === 'slot' && mode === 'copy_ready'))) {
					const { stage, percent } = self.getCopyProgress()
					const label = stage === 'reading' ? 'READING' : stage === 'copying' ? 'COPYING' : 'VERIFYING'
					if (role === 'copy')
						return {
							text:
								batch.targets.length && mode === 'copy_ready'
									? `${label}\n#${copy.source || source} → #${batch.active || copy.destination}\n${Math.min(batch.verified.length + 1, batch.targets.length)}/${batch.targets.length} · ${percent}%\n `
									: `${label}\n#${copy.source || '—'} → #${copy.destination || '—'}\n${percent}%\n `,
							bgcolor: 0x245e91,
							color: 0xffffff,
							...progressBar(e.image, percent),
						}
					if (batch.verified.includes(slotScene))
						return { text: `COPIED\n${slotTitle}`, bgcolor: 0x247449, color: 0xffffff }
					if (slotScene === batch.active)
						return {
							text: `${slotTitle}\n${batch.localPercent}%\n `,
							bgcolor: 0x245e91,
							color: 0xffffff,
							...progressBar(e.image, batch.localPercent),
						}
					return {
						text: `${batch.targets.includes(slotScene) ? 'QUEUED' : 'WAIT'}\n${slotTitle}`,
						bgcolor: 0x465160,
						color: 0xffffff,
					}
				}
				if (role === 'copy' && copy.status === 'verified' && batch.verified.length)
					return {
						text: `COPIED #${copy.source} →\n${targetList(batch.verified)}\nVERIFIED`,
						bgcolor: 0x247449,
						color: 0xffffff,
					}
				if (role === 'copy' && copy.status === 'failed')
					return {
						text:
							mode === 'copy_failed'
								? `COPY STOPPED\n#${copy.source} → #${batch.failed || copy.destination || '—'}\n${self.getCopyProgress().noWrite ? 'NO WRITE' : 'CHECK'}`
								: self.getCopyProgress().noWrite
									? 'COPY\nNO WRITE'
									: 'COPY\nCHECK SCENE',
						bgcolor: 0x8a3033,
						color: 0xffffff,
					}
				if (
					role === 'sync' ||
					(role === 'slot' &&
						mode === 'recall' &&
						slot &&
						self.getServiceScene(slot.id) !== 0 &&
						self.getLastSceneForButtons() === self.getServiceScene(slot.id))
				) {
					// Successful background reads are intentionally invisible on the scene keys.
					// Keep the original sync variable and warning states for diagnostics.
					const label = self.getSyncLabel()
					const match = /^SYNC (\d+)%$/.exec(label)
					const title = role === 'sync' ? 'SYNC ALL' : slotTitle
					if (role === 'slot' && self.config.protectedReadback === false) return { text: `${title}\nMIDI ONLY` }
					if (label === 'SYNCED' || label === 'TARGETED READ') return { text: title }
					return {
						text: `${title}\n${label}${match ? '\n ' : ''}`,
						...(match ? progressBar(e.image, Number(match[1])) : {}),
					}
				}
				if (role === 'slot' && slot) {
					if (mode === 'copy_source') return { text: `COPY FROM\n${slotTitle}` }
					if (mode === 'copy_destination' || mode === 'copy_ready') return { text: `COPY TO\n${slotTitle}` }
					return { text: slotTitle }
				}
				if (role === 'copy' || role === 'store') {
					const color = role === 'copy' ? 0x244f85 : 0x7041a3
					return {
						text: role === 'copy' ? 'COPY\nSCENE' : 'STORE\nMIXER',
						alignment: 'center:bottom',
						size:
							e.image && e.image.height >= 32
								? Math.max(7, Math.floor(Math.min(e.image.width, e.image.height) * 0.24))
								: 'auto',
						bgcolor: color,
						color: 0xffffff,
						...commandIcon(e.image, role, color),
					}
				}
				return {}
			},
		},
		service_store_select: {
			type: 'boolean',
			name: 'Service Store — choose destination',
			defaultStyle: { bgcolor: 0x79562c, color: 0xffffff },
			options: slots,
			callback: (e) => {
				const slot = SERVICE_SLOTS.find((s) => s.id === String(e.options.slot))
				return (
					!!slot && !!self.getServiceScene(slot.id) && ['store_select', 'store_confirm'].includes(self.getServiceMode())
				)
			},
		},
		service_store_confirm: {
			type: 'boolean',
			name: 'Service Store — selected destination',
			defaultStyle: { bgcolor: 0xffd43b, color: 0x171717 },
			options: slots,
			callback: (e) => {
				const slot = SERVICE_SLOTS.find((s) => s.id === String(e.options.slot))
				return (
					!!slot &&
					self.getServiceMode() === 'store_confirm' &&
					self.getStoreTargets().includes(self.getServiceScene(slot.id))
				)
			},
		},
		service_store_locked: {
			type: 'boolean',
			name: 'Service Store — buttons locked during write',
			defaultStyle: { bgcolor: 0x555555, color: 0xffffff },
			options: [],
			callback: () => ['store_running', 'store_failed'].includes(self.getServiceMode()),
		},
		service_store_target: {
			type: 'boolean',
			name: 'Service Store — selected button progress',
			defaultStyle: { bgcolor: 0x245e91, color: 0xffffff },
			options: [...slots, phases],
			callback: (e) =>
				['store_running', 'store_failed'].includes(self.getServiceMode()) &&
				self.getServiceStoreSlot() === String(e.options.slot) &&
				self.getServiceStorePhase() === String(e.options.phase),
		},
		service_store_control_select: {
			type: 'boolean',
			name: 'Service Store — selecting destination',
			defaultStyle: { bgcolor: 0xa62a35, color: 0xffffff },
			options: [],
			callback: () => self.getServiceMode() === 'store_select',
		},
		service_store_control_confirm: {
			type: 'boolean',
			name: 'Service Store — awaiting batch confirmation',
			defaultStyle: { bgcolor: 0xffd43b, color: 0x171717 },
			options: [],
			callback: () => self.getServiceMode() === 'store_confirm',
		},
		service_store_phase: {
			type: 'boolean',
			name: 'Service Store — progress or result',
			defaultStyle: { bgcolor: 0x245e91, color: 0xffffff },
			options: [phases],
			callback: (e) => self.getServiceStorePhase() === String(e.options.phase),
		},
		service_button_source: {
			type: 'boolean',
			name: 'Service button — select COPY FROM',
			defaultStyle: { bgcolor: 0x245e91, color: 0xffffff },
			options: [
				{
					type: 'dropdown',
					id: 'slot',
					label: 'Scene slot',
					default: 'walkIn',
					choices: SERVICE_SLOTS.map((x) => ({ id: x.id, label: serviceSlotLabel(self.config, x.id) })),
				},
			],
			callback: () => self.getServiceMode() === 'copy_source',
		},
		service_button_destination: {
			type: 'boolean',
			name: 'Service button — select COPY TO',
			defaultStyle: { bgcolor: 0x79562c, color: 0xffffff },
			options: [
				{
					type: 'dropdown',
					id: 'slot',
					label: 'Scene slot',
					default: 'walkIn',
					choices: SERVICE_SLOTS.map((x) => ({ id: x.id, label: serviceSlotLabel(self.config, x.id) })),
				},
			],
			callback: () => ['copy_destination', 'copy_ready'].includes(self.getServiceMode()),
		},
		service_button_ready: {
			type: 'boolean',
			name: 'Service button — selected target pending confirmation',
			defaultStyle: { bgcolor: 0xffd43b, color: 0x171717 },
			options: [
				{
					type: 'dropdown',
					id: 'slot',
					label: 'Scene slot',
					default: 'walkIn',
					choices: SERVICE_SLOTS.map((x) => ({ id: x.id, label: serviceSlotLabel(self.config, x.id) })),
				},
			],
			callback: (e) => {
				const slot = SERVICE_SLOTS.find((x) => x.id === String(e.options.slot))
				return (
					!!slot &&
					self.getServiceMode() === 'copy_ready' &&
					self.getCopyTargets().includes(self.getServiceScene(slot.id))
				)
			},
		},
		service_button_recall: {
			type: 'boolean',
			name: 'Service button — normal RECALL mode',
			defaultStyle: { bgcolor: 0x79562c, color: 0xffffff },
			options: [],
			callback: () => self.getServiceMode() === 'recall',
		},
		service_button_active: {
			type: 'boolean',
			name: 'Service button — last recalled / sent scene (green)',
			description:
				'Immediate green after a Companion scene command; also follows mixer MIDI scene messages. Local scene sends are not confirmed mixer readbacks.',
			defaultStyle: { bgcolor: 0x247449, color: 0xffffff },
			options: [
				{
					type: 'dropdown',
					id: 'slot',
					label: 'Scene slot',
					default: 'walkIn',
					choices: SERVICE_SLOTS.map((x) => ({ id: x.id, label: serviceSlotLabel(self.config, x.id) })),
				},
			],
			callback: (e) => {
				const slot = SERVICE_SLOTS.find((x) => x.id === String(e.options.slot))
				return (
					!!slot &&
					self.getServiceMode() === 'recall' &&
					self.getLastSceneForButtons() === self.getServiceScene(slot.id) &&
					self.getServiceScene(slot.id) !== 0
				)
			},
		},
		service_mode_source: {
			type: 'boolean',
			name: 'Service — choosing copy source',
			defaultStyle: { bgcolor: 0xa62a35, color: 0xffffff },
			options: [],
			callback: () => self.getServiceMode() === 'copy_source',
		},
		service_mode_destination: {
			type: 'boolean',
			name: 'Service — choosing copy destination',
			defaultStyle: { bgcolor: 0xa62a35, color: 0xffffff },
			options: [],
			callback: () => self.getServiceMode() === 'copy_destination',
		},
		service_mode_ready: {
			type: 'boolean',
			name: 'Service — copy source & destinations selected',
			defaultStyle: { bgcolor: 0xffd43b, color: 0x171717 },
			options: [],
			callback: () => self.getServiceMode() === 'copy_ready',
		},
		service_copy_source_selected: {
			type: 'boolean',
			name: 'Service — Selected copy SOURCE',
			defaultStyle: { bgcolor: 0x245e91, color: 0xffffff },
			options: [
				{
					type: 'dropdown',
					id: 'slot',
					label: 'Scene slot',
					default: 'walkIn',
					choices: SERVICE_SLOTS.map((x) => ({ id: x.id, label: serviceSlotLabel(self.config, x.id) })),
				},
			],
			callback: (e) => {
				const slot = SERVICE_SLOTS.find((x) => x.id === String(e.options.slot))
				return (
					!!slot &&
					self.getServiceScene(slot.id) !== 0 &&
					self.getSelectedCopyScene('source') === self.getServiceScene(slot.id)
				)
			},
		},
		service_copy_destination_selected: {
			type: 'boolean',
			name: 'Service — Selected copy DESTINATION',
			defaultStyle: { bgcolor: 0x79562c, color: 0xffffff },
			options: [
				{
					type: 'dropdown',
					id: 'slot',
					label: 'Scene slot',
					default: 'walkIn',
					choices: SERVICE_SLOTS.map((x) => ({ id: x.id, label: serviceSlotLabel(self.config, x.id) })),
				},
			],
			callback: (e) => {
				const slot = SERVICE_SLOTS.find((x) => x.id === String(e.options.slot))
				return (
					!!slot && self.getServiceScene(slot.id) !== 0 && self.getCopyTargets().includes(self.getServiceScene(slot.id))
				)
			},
		},
		service_copy_armed: {
			type: 'boolean',
			name: 'Service — Copy armed',
			defaultStyle: { bgcolor: 0xa62a35, color: 0xffffff },
			options: [],
			callback: () => self.getServiceCopyArmed(),
		},
		service_copy_running: {
			type: 'boolean',
			name: 'Service — Selected copy is running',
			defaultStyle: { bgcolor: 0x245e91, color: 0xffffff },
			options: [],
			callback: () => self.getCopyStatus().status === 'running',
		},
		service_copy_verified: {
			type: 'boolean',
			name: 'Service — Selected copy readback verified',
			defaultStyle: { bgcolor: 0x247449, color: 0xffffff },
			options: [],
			callback: () => self.getCopyStatus().status === 'verified',
		},
		service_copy_failed: {
			type: 'boolean',
			name: 'Service — Selected copy failed or unverified',
			defaultStyle: { bgcolor: 0x8a3033, color: 0xffffff },
			options: [],
			callback: () => self.getCopyStatus().status === 'failed',
		},
		scene_copy_running: {
			type: 'boolean',
			name: 'Scene Copy — In progress',
			description: 'True while a copy to this destination is in progress.',
			defaultStyle: { bgcolor: 0x245e91, color: 0xffffff },
			options: [{ type: 'number', id: 'destination', label: 'Destination scene', default: 190, min: 1, max: 500 }],
			callback: (e) =>
				self.getCopyStatus().status === 'running' && self.getCopyStatus().destination === Number(e.options.destination),
		},
		scene_copy_verified: {
			type: 'boolean',
			name: 'Scene Copy — Verified',
			description: 'True when destination scene content matched the source in a readback.',
			defaultStyle: { bgcolor: 0x247449, color: 0xffffff },
			options: [{ type: 'number', id: 'destination', label: 'Destination scene', default: 190, min: 1, max: 500 }],
			callback: (e) =>
				self.getCopyStatus().status === 'verified' &&
				self.getCopyStatus().destination === Number(e.options.destination),
		},
		scene_copy_failed: {
			type: 'boolean',
			name: 'Scene Copy — Not verified / failed',
			description:
				'True if the latest attempted copy to this destination did not verify. It may require inspecting destination in GLD.',
			defaultStyle: { bgcolor: 0x8a3033, color: 0xffffff },
			options: [{ type: 'number', id: 'destination', label: 'Destination scene', default: 190, min: 1, max: 500 }],
			callback: (e) =>
				self.getCopyStatus().status === 'failed' && self.getCopyStatus().destination === Number(e.options.destination),
		},
		scene_active: {
			type: 'boolean',
			name: 'Scene — Last observed recall',
			description:
				'Green for most recent scene sent by Companion or reported by mixer MIDI. A sent command is not proof that the GLD executed it.',
			defaultStyle: { bgcolor: 0x247449, color: 0xffffff },
			options: [{ type: 'number', id: 'scene', label: 'Scene number', default: 1, min: 1, max: 500 }],
			callback: (event) => {
				const scene = Number(event.options.scene)
				return Number.isInteger(scene) && scene >= 1 && scene <= 500 && self.getLastSceneForButtons() === scene
			},
		},
		scene_requested: {
			type: 'boolean',
			name: 'Scene — Recall requested (awaiting GLD)',
			description:
				'True only while a Stream Deck recall request is waiting for mixer-originated MIDI confirmation; never marks a scene active.',
			defaultStyle: { bgcolor: 0x245e91, color: 0xffffff },
			options: [{ type: 'number', id: 'scene', label: 'Scene number', default: 1, min: 1, max: 500 }],
			callback: (event) => {
				const scene = Number(event.options.scene)
				const state = self.getSceneState()
				return (
					Number.isInteger(scene) &&
					scene >= 1 &&
					scene <= 500 &&
					state.status === 'requested' &&
					state.lastRequested === scene &&
					self.getLastSceneForButtons() !== scene
				)
			},
		},
		scene_unverified: {
			type: 'boolean',
			name: 'Scene — Recall unverified',
			description:
				'True when a Companion recall was sent but no mixer-originated scene confirmation arrived within 7 seconds.',
			defaultStyle: { bgcolor: 0x8a3033, color: 0xffffff },
			options: [{ type: 'number', id: 'scene', label: 'Scene number', default: 1, min: 1, max: 500 }],
			callback: (event) => {
				const scene = Number(event.options.scene)
				const state = self.getSceneState()
				return (
					Number.isInteger(scene) &&
					scene >= 1 &&
					scene <= 500 &&
					state.status === 'unverified' &&
					state.lastRequested === scene &&
					self.getLastSceneForButtons() !== scene
				)
			},
		},
		mute_state: {
			type: 'boolean',
			name: 'Mute — Status (confirmed)',
			description:
				'Changes button color from validated read-only AH-Net mute state or incoming MIDI feedback. Preset colors: red = muted, green = live, grey = unknown (not synchronized).',
			defaultStyle: { bgcolor: 0xff0000, color: 0xffffff },
			options: [
				{
					type: 'dropdown',
					id: 'kind',
					label: 'Control',
					default: 'input',
					choices: [
						{ id: 'input', label: 'Input' },
						{ id: 'dca', label: 'DCA' },
						{ id: 'main', label: 'Main LCR' },
						{ id: 'sub', label: 'SUB' },
					],
				},
				{ type: 'number', id: 'index', label: 'Input / DCA number (Main/SUB use 1)', default: 1, min: 1, max: 48 },
				{
					type: 'dropdown',
					id: 'state',
					label: 'When',
					default: 'muted',
					choices: [
						{ id: 'muted', label: 'Muted' },
						{ id: 'unmuted', label: 'Unmuted' },
					],
				},
			],
			callback: (event) => {
				const kind = String(event.options.kind) as 'input' | 'dca' | 'main' | 'sub'
				const index = kind === 'main' || kind === 'sub' ? 1 : Number(event.options.index)
				if (!Number.isInteger(index) || index < 1 || index > (kind === 'input' ? 48 : kind === 'dca' ? 16 : 1))
					return false
				const current = self.getMuteState(kind, index)
				return current !== undefined && current === (String(event.options.state) === 'muted')
			},
		},
	})
}
