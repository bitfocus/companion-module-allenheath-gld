import { SERVICE_SLOTS, serviceSlotLabel } from './service-layout.js'
import type ModuleInstance from './main.js'

// Action IDs are intentionally unchanged from Dev72 so existing Stream Deck
// buttons keep working after the module is upgraded.
export type ActionsSchema = {
	recoverProtectedConnection: { options: { confirmation: string } }
	standaloneTemplateStore: { options: { template: number; destination: number; confirmation: string } }
	inspectPreviousStore59: { options: Record<string, never> }
	diagnosticAllInputFaders: { options: Record<string, never> }
	diagnosticCh38Reconstruct: { options: Record<string, never> }
	diagnosticEditorRegisteredLiveScene: { options: Record<string, never> }
	auditSelectedScene: { options: { scene: number } }
	experimentalStore59: { options: { confirm: string } }
	diagnosticPersistentProbe: { options: Record<string, never> }
	diagnosticFullSnapshot: { options: { oracleScene?: number; baselineScene?: number; routingChannels?: string } }
	diagnosticProcessing: { options: { channels: string } }
	diagnosticAllStripState: { options: Record<string, never> }
	diagnosticAllInputState: { options: Record<string, never> }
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
	storeScene: { options: { scene: number; confirm: string } }
	copyScene: { options: { source: number; destination: number; confirm: string } }
	refreshChannelNames: { options: Record<string, never> }
	healthRefresh: { options: Record<string, never> }
	undoSceneWrite: { options: Record<string, never> }
	restoreSceneBackup: { options: { backupId: string; confirmation: string } }
	productionSummary: { options: Record<string, never> }
	experimentalRead: { options: Record<string, never> }
	diagnosticSceneRecordAudit: { options: { scene: number } }
	diagnosticVerifiedControlThenLive: { options: Record<string, never> }
	diagnosticCompareStoredScene: { options: { scene: number } }
	diagnosticLiveScene: { options: { controlScene: number } }
	diagnosticSceneReadPair: { options: Record<string, never> }
	diagnosticSceneTransferTransport: { options: Record<string, never> }
	diagnosticDynamicTagAndSceneContents: { options: Record<string, never> }
	diagnosticWatchPhysicalStore: { options: { scene: number } }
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
	serviceCopySelected: { options: Record<string, never> }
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
			name: 'SCENE WORKFLOW — Smart scene button (Recall / Copy / Store)',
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
		serviceCopySelected: {
			name: 'Archived — Legacy copy confirmation (use yellow Copy button)',
			description: 'Legacy action retained for compatibility; confirm using the yellow Copy button instead.',
			options: [],
			callback: async () => self.copySelectedScenes(),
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
		storeScene: {
			name: 'Archived — Native Store (disabled; use Store Mixer)',
			description:
				'Native full Store was not available in DEV180. Use the protected Store Mixer workflow for mapped-state storage.',
			options: [
				{ type: 'number', id: 'scene', label: 'Destination scene (1–500)', default: 190, min: 1, max: 500 },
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
				self.sceneWrite('store', Number(e.options.scene), undefined, String(e.options.confirm) === 'yes'),
		},
		copyScene: {
			name: '14 · Scene — Copy stored scene',
			description:
				'Copies a stored GLD scene to another stored scene (1–500) without recalling either scene. OVERWRITES destination. Verifies scene content by reading destination back. Supports populated and confirmed blank destinations. No recall.',
			options: [
				{ type: 'number', id: 'source', label: 'Source (1–500)', default: 56, min: 1, max: 500 },
				{
					type: 'number',
					id: 'destination',
					label: 'Destination (OVERWRITTEN, 1–500)',
					default: 190,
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
				self.sceneWrite(
					'copy',
					Number(e.options.destination),
					Number(e.options.source),
					String(e.options.confirm) === 'yes',
				),
		},
		standaloneTemplateStore: {
			name: 'DEV134 · Standalone PARTIAL template Store (OVERWRITES)',
			description:
				'Off-service only. Unknown bytes inherited from template; NOT full live Store. Existing disposable destination required. No automatic recall.',
			options: [
				{ type: 'number', id: 'template', label: 'Template scene (1–500)', default: 58, min: 1, max: 500 },
				{
					type: 'number',
					id: 'destination',
					label: 'Disposable destination (OVERWRITTEN)',
					default: 59,
					min: 1,
					max: 500,
				},
				{
					type: 'textinput',
					id: 'confirmation',
					label: 'Type OVERWRITE <destination> PARTIAL (e.g. OVERWRITE 59 PARTIAL)',
					default: '',
				},
			],
			callback: (e) => {
				const template = Number(e.options.template),
					destination = Number(e.options.destination),
					confirmation = String(e.options.confirmation ?? '')
				if (
					!Number.isInteger(template) ||
					template < 1 ||
					template > 500 ||
					!Number.isInteger(destination) ||
					destination < 1 ||
					destination > 500 ||
					template === destination ||
					confirmation !== `OVERWRITE ${destination} PARTIAL`
				) {
					self.log('warn', 'DEV134 Store blocked: invalid scene or missing exact partial overwrite confirmation')
					return
				}
				void self.diagnosticFullSnapshot(0, false, template, { destination, confirmation })
			},
		},
		auditSelectedScene: {
			name: 'AUDIT — Verify live mapped state against saved scene (read only)',
			description:
				'After a manual recall with PA isolated, compare mapped live state against selected scene. Filters/safes may intentionally prevent matches.',
			options: [{ type: 'number', id: 'scene', label: 'Saved scene', default: 59, min: 1, max: 500 }],
			callback: (e) => {
				void self.diagnosticFullSnapshot(0, false, Number(e.options.scene))
			},
		},
		inspectPreviousStore59: {
			name: 'ZZ · Advanced diagnostic — DEV133 · Verify previous Scene 59 (READ ONLY)',
			options: [],
			callback: () => {
				void self.diagnosticPreviousStore59()
			},
		},
		experimentalStore59: {
			name: 'Archived — Fixed Scene 59 Store (disabled)',
			description: 'Retained for existing button compatibility. Use the Store Mixer workflow instead. No writes.',
			options: [
				{
					type: 'dropdown',
					id: 'confirm',
					label: 'Authorize overwrite of disposable Scene 59?',
					default: 'no',
					choices: [
						{ id: 'no', label: 'NO — disabled' },
						{ id: 'yes', label: 'YES — overwrite Scene 59 only' },
					],
				},
			],
			callback: () => self.log('warn', 'Archived fixed-scene Store disabled; use Store Mixer. No write sent.'),
		},
		diagnosticPersistentProbe: {
			name: 'Archived · Persistent session probe (disabled)',
			description: 'Retained for existing button compatibility. Logs an informational message; no network activity.',
			options: [],
			callback: () => {
				void self.diagnosticPersistentProbe()
			},
		},
		diagnosticFullSnapshot: {
			name: 'AUDIT — Full mapped-state and Editor comparison (read only)',
			description:
				'Full mapped-state audit, or targeted routing evidence when channels are entered. Both read only. Not a complete live scene.',
			options: [
				{ type: 'number', id: 'baselineScene', label: 'Baseline saved scene', default: 58, min: 1, max: 500 },
				{
					type: 'number',
					id: 'oracleScene',
					label: 'Independent Editor scene (0 = off; must differ from baseline)',
					default: 0,
					min: 0,
					max: 500,
				},
				{
					type: 'textinput',
					id: 'routingChannels',
					label: 'Routing evidence only: 1–4 channels (blank = full audit)',
					default: '',
				},
			],
			callback: (e) => {
				const channels = String(e.options.routingChannels ?? '').trim()
				if (channels)
					void self.diagnosticRoutingEvidence(
						Number(e.options.baselineScene ?? 58),
						Number(e.options.oracleScene ?? 0),
						channels,
					)
				else
					void self.diagnosticFullSnapshot(
						Number(e.options.oracleScene ?? 0),
						false,
						Number(e.options.baselineScene ?? 58),
					)
			},
		},
		diagnosticProcessing: {
			name: 'ZZ · Advanced diagnostic — DEV125 · Channel processing + routing audit (READ ONLY)',
			description:
				'Compare selected input processing and same-numbered preamp sockets against Scene 58; routing raw observation only.',
			options: [
				{ type: 'textinput', id: 'channels', label: 'Input channels (1–4, comma separated)', default: '38,40' },
			],
			callback: (e) => {
				void self.diagnosticProcessing(String(e.options.channels))
			},
		},
		diagnosticAllStripState: {
			name: 'ZZ · Advanced diagnostic — DEV122 · All strip faders + mutes (READ ONLY)',
			description:
				'Compare fresh input, DCA, Mix and captured FX fields in saved Scene 58. Candidate only; no writes or cache updates.',
			options: [],
			callback: () => {
				void self.diagnosticAllInputState(true)
			},
		},
		diagnosticAllInputState: {
			name: 'ZZ · Advanced diagnostic — DEV121 · All input faders + mutes (READ ONLY)',
			description:
				'Read fresh input faders and mutes and compare candidate fields in saved Scene 58. No writes or cache updates.',
			options: [],
			callback: () => {
				void self.diagnosticAllInputState()
			},
		},
		diagnosticAllInputFaders: {
			name: 'ZZ · Advanced diagnostic — DEV118 · All 48 input faders (READ ONLY)',
			description:
				'Read fresh input faders and compare candidate fields in saved Scene 58. No writes or cache updates.',
			options: [],
			callback: () => {
				void self.diagnosticAllInputFaders()
			},
		},
		diagnosticCh38Reconstruct: {
			name: 'ZZ · Advanced diagnostic — DEV117 · CH38 live reconstruction (READ ONLY)',
			description: 'Compare fresh CH38 fader read with candidate fields in saved Scene 58. No writes or cache updates.',
			options: [],
			callback: () => {
				void self.diagnosticCh38Reconstruct()
			},
		},
		diagnosticSceneRecordAudit: {
			name: 'DEV116 · Audit saved scene records (READ ONLY)',
			description:
				'Parse and roundtrip a saved scene; compare consecutive reads of same scene by named records. Does not read the complete live state or write anything.',
			options: [{ type: 'number', id: 'scene', label: 'Saved scene', default: 58, min: 1, max: 500 }],
			callback: (e) => {
				void self.diagnosticSceneRecordAudit(Number(e.options.scene))
			},
		},
		diagnosticVerifiedControlThenLive: {
			name: 'ZZ · Advanced diagnostic — DEV114 · Scene 56 then LIVE Scene 0 (SAME AH-Net session; READ ONLY)',
			description:
				'Uses fully verified Scene 56 read to prime the same AH-Net connection, then sends read-only Scene 0 request. Helps isolate whether earlier empty response resulted from the unsuccessful Scene 58 priming read. Store remains disabled.',
			options: [],
			callback: () => {
				void self.diagnosticVerifiedControlThenLive()
			},
		},
		diagnosticDynamicTagAndSceneContents: {
			name: 'ZZ · Advanced diagnostic — DEV113 · Test Saved Scenes 56 + 58 (DYNAMIC AH-Net FIX; READ ONLY)',
			description:
				'Corrects incoming AH-Net session tag handling and compares complete saved Scene 56 and 58 reads, logging first 320-byte metadata and any transfer failure. No mixer or scene writes.',
			options: [],
			callback: () => {
				void self.diagnosticDynamicTagAndSceneContents()
			},
		},
		diagnosticSceneTransferTransport: {
			name: 'ZZ · Advanced diagnostic — DEV112 · Diagnose Scene 58 TCP Transfer (READ ONLY)',
			description:
				'Two read-only attempts at Scene 58 with byte-level receive telemetry to distinguish interrupted frames from console-side stalls. No scene or mixer writes.',
			options: [],
			callback: () => {
				void self.diagnosticSceneTransferTransport()
			},
		},
		diagnosticSceneReadPair: {
			name: 'ZZ · Advanced diagnostic — DEV111 · Test Scene 56 AND Scene 58 (READ ONLY)',
			description:
				'Read Scene 56 (known prior successful Copy Scene source), then Scene 58, on separate AH-Net sessions. Detailed progress and outcome in Companion log. No mixer or scene writes.',
			options: [],
			callback: () => {
				void self.diagnosticSceneReadPair()
			},
		},
		diagnosticCompareStoredScene: {
			name: 'ADMIN — Back up saved scene (read only)',
			description:
				'Read a saved scene and its filter through the protected connection. Creates a verified local backup and compares fingerprints on repeat. No recall or mixer writes. Run when mixer work is idle.',
			options: [{ type: 'number', id: 'scene', label: 'Known saved scene (1–500)', default: 58, min: 1, max: 500 }],
			callback: (e) => {
				void self.diagnosticCompareStoredScene(Number(e.options.scene ?? 58))
			},
		},
		diagnosticLiveScene: {
			name: 'ZZ · Advanced diagnostic — DEV108 · Stored-scene control + full Scene 0 read (READ ONLY)',
			description:
				'DEV108: first read a known saved scene on the same AH-Net session, then request Scene 0 and observe its full delayed response. Read-only; no scene or parameter writes. Use scene 0 to skip the control read.',
			options: [
				{
					type: 'number',
					id: 'controlScene',
					label: 'Known stored scene to read first (1–500; 0 skips)',
					default: 58,
					min: 0,
					max: 500,
				},
			],
			callback: async (e) => {
				await self.diagnosticCaptureLiveScene(Number(e.options.controlScene ?? 58))
			},
		},
		diagnosticEditorRegisteredLiveScene: {
			name: 'ZZ · Advanced diagnostic — DEV109 · Read live mix with GLD Editor event registration (READ ONLY)',
			description:
				'Diagnostic: sends the captured Patch Manager registry event announcements (1004, 1005, 1006) and reads Scene 0. No mixer data or scene writes. Returns immediately; check Companion log for results.',
			options: [],
			callback: () => {
				void self.diagnosticEditorRegisteredLiveScene()
			},
		},
		diagnosticWatchPhysicalStore: {
			name: 'ZZ · Advanced diagnostic — DEV105 · Watch physical Store via existing MIDI (READ ONLY)',
			description:
				'Observe existing MIDI-over-TCP incoming data for 30 seconds while you physically Store a disposable scene. No new connection, no scene reads or writes. Does NOT capture AH-Net.',
			options: [
				{ type: 'number', id: 'scene', label: 'Disposable scene to observe (1–500)', default: 190, min: 1, max: 500 },
			],
			callback: async (e) => {
				await self.diagnosticWatchPhysicalStore(Number(e.options.scene))
			},
		},
		undoSceneWrite: {
			name: 'Scene — Undo last verified Copy / Store (press twice)',
			description:
				'Restores original populated destinations of the last verified same-session Copy or Store. Press again within 20 seconds. Blocks changed scenes, blank originals and protected scenes; never recalls.',
			options: [],
			callback: () => {
				void self.undoSceneWrite()
			},
		},
		restoreSceneBackup: {
			name: 'ADMIN — Restore saved scene backup (same Show only)',
			description:
				'Overwrites original scene only. Enter backup ID from log and RESTORE <scene> SAME SHOW. Backs up current destination first; verifies exact metadata, scene and recall filter. Never recalls. Protected or blank backups cannot be restored.',
			options: [
				{
					type: 'textinput',
					id: 'backupId',
					label: 'Backup ID from DEV167 BACKUP SAVED log',
					default: '',
					useVariables: false,
				},
				{
					type: 'textinput',
					id: 'confirmation',
					label: 'Explicit confirmation (RESTORE 67 SAME SHOW)',
					default: '',
					useVariables: false,
				},
			],
			callback: (e) => {
				void self.restoreBackup(String(e.options.backupId), String(e.options.confirmation))
			},
		},
		recoverProtectedConnection: {
			name: 'ADMIN — Recover protected AH-Net connection',
			description:
				'After inspecting console stability, connect MIDI for at least 60 seconds, enter RECOVER, and press. Keeps cooldown, refuses pending scene writes or an active/stale session lock. No automatic write or replay.',
			options: [{ type: 'textinput', id: 'confirmation', label: 'Type RECOVER after inspecting console', default: '' }],
			callback: async (e) => self.recoverProtection(String(e.options.confirmation ?? '')),
		},
		healthRefresh: {
			name: '12 · GLD — Refresh health / read-only sync',
			description: 'Refreshes read-only mixer state using the maintained connection. No mixer writes.',
			options: [],
			callback: () => self.requestHealthRefresh(),
		},
		productionSummary: {
			name: '12 · GLD — Log production health summary',
			description: 'Read-only local counters since module start. No mixer commands.',
			options: [],
			callback: () => self.logProductionSummary(),
		},
		experimentalRead: {
			name: '12 · Sync — Refresh faders + mutes',
			description:
				'Refresh current input, DCA, Main/SUB fader positions and mute status using read-only AH-Net queries. Requires sync options enabled in connection settings.',
			options: [],
			callback: () => self.requestHealthRefresh(),
		},
	} satisfies Parameters<typeof self.setActionDefinitions>[0]
	const permitted = new Set([
		'recoverProtectedConnection',
		'serviceFadeButton',
		'serviceStoreButton',
		'standaloneTemplateStore',
		'restoreSceneBackup',
		'copyScene',
		'serviceCopyButton',
		'serviceBeginCopy',
		'serviceSelectScene',
		'serviceSelectNumber',
		'serviceArmCopy',
		'serviceCopySelected',
		'undoSceneWrite',
		'diagnosticCompareStoredScene',
		'refreshChannelNames',
		'serviceContextPress',
		'serviceRecall',
		'serviceCancelWorkflow',
		'serviceCancelCopy',
		'toggleMute',
		'mute',
		'extraMute',
		'namedOutputMute',
		'inputRelative',
		'extraRelative',
		'namedOutputRelative',
		'setFader',
		'extraFader',
		'namedOutputFader',
		'recallScene',
		'healthRefresh',
		'productionSummary',
		'experimentalRead',
	])
	for (const [id, def] of Object.entries(definitions)) {
		if (!permitted.has(id)) {
			def.name =
				'ZZ · Archived (disabled) — ' +
				def.name.replace(/^(?:ZZ · Advanced diagnostic — |Archived diagnostic — |Archived — |Archived · )/, '')
			Object.assign(def, { description: 'Retained for existing button compatibility. Disabled; no mixer traffic.' })
			def.callback = () => self.log('warn', 'DEV188 ' + id + ' archived; no legacy AH-Net traffic')
		}
	}
	self.setActionDefinitions(definitions)
}
