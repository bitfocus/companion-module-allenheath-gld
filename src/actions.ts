import { SERVICE_SLOTS, serviceSlotLabel } from './service-layout.js'
import type ModuleInstance from './main.js'

export type ActionsSchema = {
	recoverProtectedConnection: { options: { confirmation: string } }
	inputRelative: { options: { channel: number; mode: string; step: number; change: string } }
	namedOutputRelative: { options: { output: string; mode: string; step: number; change: string } }
	extraRelative: { options: { index: number; mode: string; step: number; change: string } }
	mute: { options: { channel: number; mute: string } }
	namedOutputMute: { options: { output: string; mute: string } }
	extraMute: { options: { index: number; mute: string } }
	setFader: { options: { channel: number; level: string } }
	namedOutputFader: { options: { output: string; level: string } }
	extraFader: { options: { index: number; level: string } }
	recallScene: { options: { scene: number } }
	copyScene: { options: { source: number; destination: number; confirm: string } }
	refreshChannelNames: { options: Record<string, never> }
	healthRefresh: { options: Record<string, never> }
	undoSceneWrite: { options: Record<string, never> }
	experimentalRead: { options: Record<string, never> }
	serviceRecall: { options: { slot: string } }
	serviceFadeButton: { options: Record<string, never> }
	serviceStoreButton: { options: Record<string, never> }
	serviceContextPress: { options: { slot: string } }
	serviceCopyButton: { options: Record<string, never> }
	serviceBeginCopy: { options: Record<string, never> }
	serviceCancelWorkflow: { options: Record<string, never> }
	serviceArmCopy: { options: Record<string, never> }
	serviceCancelCopy: { options: Record<string, never> }
	serviceSelectScene: { options: { role: string; slot: string } }
	serviceSelectNumber: { options: { role: string; scene: number } }
	toggleMute: { options: { kind: string; index: number } }
}

export function UpdateActions(self: ModuleInstance): void {
	const input = { type: 'number' as const, id: 'channel' as const, label: 'Input channel', default: 1, min: 1, max: 48 }
	const dca = { type: 'number' as const, id: 'index' as const, label: 'DCA number', default: 1, min: 1, max: 16 }
	const output = {
		type: 'dropdown' as const,
		id: 'output' as const,
		label: 'Master',
		default: 'main',
		choices: [
			{ id: 'main', label: 'Main LCR' },
			{ id: 'sub', label: 'SUB' },
		],
	}
	const mute = {
		type: 'dropdown' as const,
		id: 'mute' as const,
		label: 'Set mute',
		default: 'true',
		choices: [
			{ id: 'true', label: 'Muted' },
			{ id: 'false', label: 'Unmuted' },
		],
	}
	const level = {
		type: 'textinput' as const,
		id: 'level' as const,
		label: 'Level in dB (or -inf)',
		default: '-20',
		useVariables: false,
	}
	const mode = {
		type: 'dropdown' as const,
		id: 'mode' as const,
		label: 'Amount',
		default: 'preset',
		choices: [
			{ id: 'preset', label: 'Choose a step' },
			{ id: 'custom', label: 'Custom dB change' },
		],
	}
	const step = {
		type: 'dropdown' as const,
		id: 'step' as const,
		label: 'Fader change',
		default: 1,
		choices: [-5, -3, -1, -0.5, 0.5, 1, 3, 5].map((n) => ({ id: n, label: `${n > 0 ? '+' : ''}${n} dB` })),
	}
	const change = {
		type: 'textinput' as const,
		id: 'change' as const,
		label: 'Custom amount (+2.5 or -0.75)',
		default: '+1',
		useVariables: false,
	}
	const validInput = (value: number) => Number.isInteger(value) && value >= 1 && value <= 48
	const validDca = (value: number) => Number.isInteger(value) && value >= 1 && value <= 16
	const isOutput = (value: string): value is 'main' | 'sub' => value === 'main' || value === 'sub'

	const scalarText = (value: unknown): string =>
		typeof value === 'string' || typeof value === 'number' ? String(value) : ''
	function getChange(options: Record<string, unknown>, limit: number): number | undefined {
		const raw = options.mode === 'custom' ? scalarText(options.change).trim() : scalarText(options.step)
		if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw)) {
			self.log('warn', `Fader adjustment must be a number from -${limit} to +${limit} dB.`)
			return undefined
		}
		const amount = Number(raw)
		if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) > limit) {
			self.log('warn', `Fader adjustment must be nonzero and within ±${limit} dB.`)
			return undefined
		}
		return amount
	}

	const definitions = {
		refreshChannelNames: {
			name: 'GLD — Refresh input and DCA names (read only)',
			description:
				'Read 48 input and 16 DCA names from the live GLD; does not change mixer settings. Run when mixer is connected and idle.',
			options: [],
			callback: async () => self.refreshChannelNames(),
		},
		serviceContextPress: {
			name: 'SCENE WORKFLOW — Smart scene button (Recall, Copy, Store, Crossfade)',
			description:
				'Normally recalls assigned scene. In Copy or PARTIAL Store mode, toggles destinations without recall; confirm with the yellow Copy or Store button.',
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
				if (slot) self.serviceScenePress(slot.id)
			},
		},
		serviceFadeButton: {
			name: 'SCENE WORKFLOW — SET CROSSFADE DURATION',
			description:
				'Set native saved-scene crossfade without recall. Press FADE, select populated writable scenes, press FADE again, then choose a preset or adjust custom duration and Apply.',
			options: [],
			callback: async () => self.serviceFadeButtonPress(),
		},
		serviceStoreButton: {
			name: 'SCENE WORKFLOW — STORE MIXER (PARTIAL, select and confirm batch)',
			description:
				'Capture mapped live settings once and apply to selected existing scenes, preserving each destination’s unmapped data. Press yellow Store to confirm or red Copy to cancel. Enable in connection settings.',
			options: [],
			callback: async () => self.serviceStoreButtonPress(),
		},
		serviceCopyButton: {
			name: 'SCENE WORKFLOW — COPY SCENE (start / confirm batch)',
			options: [],
			callback: async () => {
				await self.serviceCopyButtonPress()
			},
		},
		serviceBeginCopy: {
			name: 'SCENE WORKFLOW — Begin COPY setup (use scene slots)',
			description:
				'Switch recall buttons into COPY FROM selection; select one source and one or more destinations. Press yellow Copy to confirm. No selection recalls a scene.',
			options: [],
			callback: () => self.beginServiceCopy(),
		},
		serviceCancelWorkflow: {
			name: 'SCENE WORKFLOW — Cancel and return to RECALL',
			description: 'Cancel copy setup and return all scene slots to normal scene recall; does not write anything.',
			options: [],
			callback: () => self.cancelServiceWorkflow(),
		},
		serviceRecall: {
			name: '15 · SCENE WORKFLOW — Recall scene slot',
			description: 'Recalls the scene assigned to this named scene slot in GLD connection settings.',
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
				if (slot) self.recallServiceSlot(slot.id)
			},
		},
		serviceSelectScene: {
			name: '16 · SCENE WORKFLOW — Select source or destination',
			description:
				'Choose the stored scene to copy FROM or the scene to OVERWRITE; this does not recall the scene or change the live mix.',
			options: [
				{
					type: 'dropdown',
					id: 'role',
					label: 'Set',
					default: 'source',
					choices: [
						{ id: 'source', label: 'COPY FROM (source)' },
						{ id: 'destination', label: 'COPY TO (destination)' },
					],
				},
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
				const role = String(e.options.role)
				if (slot && (role === 'source' || role === 'destination')) self.selectCopySlot(role, slot.id)
			},
		},
		serviceSelectNumber: {
			name: '17 · SCENE WORKFLOW — Select any scene (1–500)',
			description:
				'Select a numerical source or destination independently of configured scene slots. Does NOT recall or write the mix.',
			options: [
				{
					type: 'dropdown',
					id: 'role',
					label: 'Set',
					default: 'source',
					choices: [
						{ id: 'source', label: 'COPY FROM (source)' },
						{ id: 'destination', label: 'COPY TO (destination)' },
					],
				},
				{ type: 'number', id: 'scene', label: 'Scene (1–500)', default: 1, min: 1, max: 500 },
			],
			callback: (e) => {
				const role = String(e.options.role)
				if (role === 'source' || role === 'destination') self.selectCopyNumber(role, Number(e.options.scene))
			},
		},
		serviceArmCopy: {
			name: '18 · SCENE WORKFLOW — ARM selected copy (20s)',
			description:
				'After selecting different source and destination scenes, arm the NEXT copy for 20 seconds. This authorizes overwriting the selected destination.',
			options: [],
			callback: () => self.armServiceCopy(),
		},
		serviceCancelCopy: {
			name: '20 · SCENE WORKFLOW — Cancel overwrite authorization',
			description: 'Disarm copy without changing scenes.',
			options: [],
			callback: () => self.cancelServiceCopy(),
		},
		toggleMute: {
			name: '01 · Mute — Toggle',
			description:
				'Toggle a recently verified mute state. If unknown, queue only that flag; press again when verified. Commands are never replayed automatically. MIDI echo or targeted readback confirms the result.',
			options: [
				{
					type: 'dropdown',
					id: 'kind',
					label: 'Control',
					default: 'input',
					choices: [
						{ id: 'input', label: 'Input channel' },
						{ id: 'dca', label: 'DCA' },
						{ id: 'main', label: 'Main LCR' },
						{ id: 'sub', label: 'SUB' },
					],
				},
				{
					type: 'number',
					id: 'index',
					label: 'Channel / DCA number (ignored for Main/SUB)',
					default: 1,
					min: 1,
					max: 48,
				},
			],
			callback: async (e) => {
				const kind = String(e.options.kind)
				const index = Number(e.options.index)
				if (kind === 'input' && validInput(index)) await self.toggleMute('input', index)
				else if (kind === 'dca' && validDca(index)) await self.toggleMute('dca', index)
				else if (isOutput(kind)) await self.toggleMute(kind, 1)
				else self.log('warn', `Invalid toggle target: ${kind} ${index}`)
			},
		},
		mute: {
			name: '02 · Mute — Input: Set state',
			options: [input, mute],
			description: 'Explicitly mute or unmute an input. Does not depend on current feedback.',
			callback: async (e) => {
				const channel = Number(e.options.channel)
				if (validInput(channel)) await self.setMuteAndVerify('input', channel, String(e.options.mute) === 'true')
			},
		},
		extraMute: {
			name: '03 · Mute — DCA: Set state',
			options: [dca, mute],
			description: 'Explicitly mute or unmute a DCA. Does not depend on current feedback.',
			callback: async (e) => {
				const index = Number(e.options.index)
				if (validDca(index)) await self.setMuteAndVerify('dca', index, String(e.options.mute) === 'true')
			},
		},
		namedOutputMute: {
			name: '04 · Mute — Main / SUB: Set state',
			options: [output, mute],
			description: 'Explicitly mute or unmute a master. Uses the verified output MIDI mix mapping.',
			callback: async (e) => {
				const o = String(e.options.output)
				if (isOutput(o)) await self.setMuteAndVerify(o, 1, String(e.options.mute) === 'true')
			},
		},
		inputRelative: {
			name: '05 · Fader — Input: Raise / Lower',
			options: [input, mode, step, change],
			description: 'Adjust an input from its synchronized position. Positive values raise, negative values lower.',
			callback: async (e) => {
				const channel = Number(e.options.channel),
					amount = getChange(e.options, 10)
				if (validInput(channel) && amount !== undefined) self.adjustFader(channel, amount)
			},
		},
		extraRelative: {
			name: '06 · Fader — DCA: Raise / Lower',
			options: [dca, mode, step, change],
			description: 'Adjust a DCA using the confirmed current position obtained during automatic readback.',
			callback: async (e) => {
				const index = Number(e.options.index),
					amount = getChange(e.options, 5)
				if (validDca(index) && amount !== undefined) self.sendExtraRelative('dca', index, amount)
			},
		},
		namedOutputRelative: {
			name: '07 · Fader — Main / SUB: Raise / Lower',
			options: [output, mode, step, change],
			description: 'Adjust a named master from its synchronized position.',
			callback: async (e) => {
				const o = String(e.options.output),
					amount = getChange(e.options, 5)
				if (isOutput(o) && amount !== undefined) self.sendNamedOutputRelative(o, amount)
			},
		},
		setFader: {
			name: '08 · Fader — Input: Set dB',
			options: [input, level],
			description: 'Set an input to an exact level, from -54 to +10 dB or -inf.',
			callback: async (e) => {
				const channel = Number(e.options.channel)
				if (validInput(channel)) self.sendFader(channel, String(e.options.level))
			},
		},
		extraFader: {
			name: '09 · Fader — DCA: Set dB',
			options: [dca, level],
			description: 'Set a DCA to an exact level, from -54 to +10 dB or -inf.',
			callback: async (e) => {
				const index = Number(e.options.index)
				if (validDca(index)) self.sendExtraFader('dca', index, String(e.options.level))
			},
		},
		namedOutputFader: {
			name: '10 · Fader — Main / SUB: Set dB',
			options: [output, level],
			description: 'Set a named master to an exact level, using its verified MIDI mapping.',
			callback: async (e) => {
				const o = String(e.options.output)
				if (isOutput(o)) self.sendNamedOutputFader(o, String(e.options.level))
			},
		},
		recallScene: {
			name: '11 · Scene — Recall',
			description: 'Recall a mixer scene. This changes the live mix; automatic readback follows when enabled.',
			options: [{ type: 'number', id: 'scene', label: 'Scene number (1–500)', default: 1, min: 1, max: 500 }],
			callback: async (e) => {
				const scene = Number(e.options.scene)
				if (Number.isInteger(scene) && scene >= 1 && scene <= 500) self.recallScene(scene)
			},
		},
		copyScene: {
			name: '14 · Scene — Copy stored scene',
			description:
				'Copies a stored GLD scene to another stored scene (1–500) without recalling either scene. OVERWRITES destination. Verifies scene content by reading destination back. Supports populated and confirmed blank destinations. No recall.',
			options: [
				{ type: 'number', id: 'source', label: 'Source (1–500)', default: 1, min: 1, max: 500 },
				{
					type: 'number',
					id: 'destination',
					label: 'Destination (OVERWRITTEN, 1–500)',
					default: 2,
					min: 1,
					max: 500,
				},
				{
					type: 'dropdown',
					id: 'confirm',
					label: 'Overwrite destination scene?',
					default: 'no',
					choices: [
						{ id: 'no', label: 'No — block copy' },
						{ id: 'yes', label: 'YES — overwrite destination' },
					],
				},
			],
			callback: async (e) =>
				self.copyScene(Number(e.options.destination), Number(e.options.source), String(e.options.confirm) === 'yes'),
		},
		undoSceneWrite: {
			name: 'Scene — Undo last verified Copy, Store or Crossfade (press twice)',
			description:
				'Restores original populated destinations of the last verified same-session Copy, Store or Crossfade. Press again within 20 seconds. Blocks changed scenes, blank originals and protected scenes; never recalls.',
			options: [],
			callback: () => {
				void self.undoSceneWrite()
			},
		},
		recoverProtectedConnection: {
			name: 'ADMIN — Recover protected AH-Net connection',
			description:
				'After inspecting console stability, connect MIDI for at least 60 seconds, enter RECOVER, and press. Keeps cooldown, refuses pending scene writes or an active session. No automatic write or replay.',
			options: [{ type: 'textinput', id: 'confirmation', label: 'Type RECOVER after inspecting console', default: '' }],
			callback: async (e) => self.recoverProtection(String(e.options.confirmation ?? '')),
		},
		healthRefresh: {
			name: '12 · GLD — Refresh health / read-only sync',
			description: 'Refreshes read-only mixer state using the maintained connection. No mixer writes.',
			options: [],
			callback: () => self.requestHealthRefresh(),
		},
		experimentalRead: {
			name: '12 · Sync — Refresh faders + mutes',
			description:
				'Refresh current input, DCA, Main/SUB fader positions and mute status using read-only AH-Net queries. Requires sync options enabled in connection settings.',
			options: [],
			callback: () => self.requestHealthRefresh(),
		},
	} satisfies Parameters<typeof self.setActionDefinitions>[0]
	self.setActionDefinitions(definitions)
}
