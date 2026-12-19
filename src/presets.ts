import { SERVICE_SLOTS, serviceSlotLabel } from './service-layout.js'
import type { ModuleSchema } from './main.js'
import type ModuleInstance from './main.js'
import type { CompanionPresetDefinitions, CompanionPresetSection } from '@companion-module/base'

// Dev73 preset palette. IDs of existing commonly-used fader presets are
// preserved where practical; new toggle IDs are explicit and discoverable.
// A toggle never guesses the current state: the button stays grey until the
// AH-Net or MIDI mute feedback is confirmed.
const WHITE = 0xffffff
const CAUTION = 0xffd43b
const DARK = 0x171717
const UNKNOWN = 0x465160
const MUTED = 0xa62a35
const UNMUTED = 0x227447
const FADER = 0x244f85
const SCENE = 0x79562c
const SCENE_REQUESTED = 0x245e91
const SCENE_OBSERVED = 0x247449
const SCENE_UNVERIFIED = 0x8a3033
const SYNC = 0x286e7a
const STORE = 0x7041a3

type Target = 'input' | 'dca' | 'main' | 'sub'

export function UpdatePresets(self: ModuleInstance): void {
	const presets: CompanionPresetDefinitions<ModuleSchema> = {}
	const sections: CompanionPresetSection[] = []

	function addControl(kind: Target, index: number, label: string): string[] {
		const named = kind === 'input' || kind === 'dca'
		const buttonLabel = label
		const prefix = kind === 'input' ? `ch${index}` : kind === 'dca' ? `dca_${index}` : `named_${kind}`
		const toggleId = `${prefix}_toggle_mute`
		// This single, ready-made button includes the toggle action AND BOTH
		// feedback states. Unknown (before readback) is visibly grey, not green.
		presets[toggleId] = {
			type: 'simple',
			name: `${label} · Toggle mute (with feedback)`,
			keywords: ['mute', 'toggle', 'status', 'feedback', label],
			style: { text: `${buttonLabel}\nSYNC?`, size: 'auto', color: WHITE, bgcolor: UNKNOWN, show_topbar: false },
			steps: [{ down: [{ actionId: 'toggleMute', options: { kind, index } }], up: [] }],
			feedbacks: [
				{
					feedbackId: 'mute_state',
					options: { kind, index, state: 'muted' },
					style: { text: `${buttonLabel}\nMUTED`, color: WHITE, bgcolor: MUTED },
				},
				{
					feedbackId: 'mute_state',
					options: { kind, index, state: 'unmuted' },
					style: { text: `${buttonLabel}\nLIVE`, color: WHITE, bgcolor: UNMUTED },
				},
				...(named ? [{ feedbackId: 'channel_display' as const, options: { kind, index, role: 'mute' } }] : []),
			],
		}
		const ids: string[] = [toggleId]

		// One up and one down button per control keeps the library short.
		// Larger/finer/custom amounts remain in the Actions menu.
		for (const amount of [1, -1]) {
			const id = `${prefix}_relative_${amount < 0 ? 'minus1' : '1'}`
			const faderAction =
				kind === 'input'
					? {
							actionId: 'inputRelative' as const,
							options: { channel: index, mode: 'preset', step: amount, change: '+1' },
						}
					: kind === 'dca'
						? { actionId: 'extraRelative' as const, options: { index, mode: 'preset', step: amount, change: '+1' } }
						: {
								actionId: 'namedOutputRelative' as const,
								options: { output: kind, mode: 'preset', step: amount, change: '+1' },
							}
			const changeLabel = amount > 0 ? '+1 dB' : '-1 dB'
			presets[id] = {
				type: 'simple',
				name: `${label} · ${changeLabel}`,
				keywords: ['fader', 'adjust', 'level', label],
				style: {
					text: `${buttonLabel}\n${changeLabel}`,
					size: 'auto',
					color: WHITE,
					bgcolor: FADER,
					show_topbar: false,
				},
				steps: [{ down: [faderAction], up: [] }],
				feedbacks: named
					? [{ feedbackId: 'channel_display', options: { kind, index, role: amount > 0 ? 'up' : 'down' } }]
					: [],
			}
			ids.push(id)
		}
		return ids
	}

	// DEV94: ONE row of section buttons. Mode changes what each button does.
	const serviceIds: string[] = []
	for (const slot of SERVICE_SLOTS) {
		const label = serviceSlotLabel(self.config, slot.id)
		const id = `service_smart_${slot.id}`
		presets[id] = {
			type: 'simple',
			name: `SCENE SLOT | ${label} — SMART recall / copy / partial store`,
			keywords: ['service', 'recall', 'smart', 'copy', label],
			style: { text: label, size: 'auto', color: WHITE, bgcolor: SCENE, show_topbar: false },
			steps: [{ down: [{ actionId: 'serviceContextPress', options: { slot: slot.id } }], up: [] }],
			feedbacks: [
				// Contextual feedback overrides recall state while choosing a copy pair.
				{
					feedbackId: 'service_button_source',
					options: { slot: slot.id },
					style: { text: `COPY FROM\n${label}`, color: WHITE, bgcolor: SCENE_REQUESTED },
				},
				{
					feedbackId: 'service_button_destination',
					options: { slot: slot.id },
					style: { text: `COPY TO\n${label}`, color: WHITE, bgcolor: SCENE },
				},
				{
					feedbackId: 'service_button_ready',
					options: { slot: slot.id },
					style: { text: `SELECTED\n${label}`, color: DARK, bgcolor: CAUTION },
				},
				{
					feedbackId: 'service_store_select',
					options: { slot: slot.id },
					style: { text: `STORE TO\n${label}`, color: WHITE, bgcolor: STORE },
				},
				{
					feedbackId: 'service_store_confirm',
					options: { slot: slot.id },
					style: { text: `SELECTED\n${label}`, color: DARK, bgcolor: CAUTION },
				},
				{
					feedbackId: 'service_store_locked',
					options: {},
					style: { text: `WAIT\n${label}`, color: WHITE, bgcolor: UNKNOWN },
				},
				...(['reading', 'storing', 'verifying', 'failed'] as const).map((phase) => ({
					feedbackId: 'service_store_target' as const,
					options: { slot: slot.id, phase },
					style: {
						text: `${phase === 'failed' ? 'CHECK' : phase === 'reading' ? 'READING' : phase.toUpperCase()}\n${label}`,
						color: WHITE,
						bgcolor: phase === 'failed' ? SCENE_UNVERIFIED : STORE,
					},
				})),
				// DEV100: immediate last-scene indicator for the latest sent or mixer-reported scene.
				{
					feedbackId: 'service_button_active',
					options: { slot: slot.id },
					style: { text: `${label}`, color: WHITE, bgcolor: SCENE_OBSERVED },
				},
				{
					feedbackId: 'operation_progress',
					options: { role: 'slot', slot: slot.id, dynamicLabel: self.config[`service_dynamic_${slot.id}`] ?? '' },
				},
			],
		}
		serviceIds.push(id)
	}
	presets.service_begin_copy = {
		type: 'simple',
		name: 'COPY SCENE | Select source, multiple destinations, confirm',
		keywords: ['copy', 'begin', 'mode'],
		style: { text: 'COPY\nSCENE', size: 'auto', color: WHITE, bgcolor: FADER, show_topbar: false },
		steps: [{ down: [{ actionId: 'serviceCopyButton', options: {} }], up: [] }],
		feedbacks: [
			{ feedbackId: 'service_mode_source', options: {}, style: { text: 'CANCEL\nCOPY', color: WHITE, bgcolor: MUTED } },
			{
				feedbackId: 'service_mode_destination',
				options: {},
				style: { text: 'CANCEL\nCOPY', color: WHITE, bgcolor: MUTED },
			},
			{
				feedbackId: 'service_mode_ready',
				options: {},
				style: { text: 'CONFIRM\nCOPY', color: DARK, bgcolor: CAUTION },
			},
			{
				feedbackId: 'service_copy_running',
				options: {},
				style: { text: 'COPYING…', color: WHITE, bgcolor: SCENE_REQUESTED },
			},
			{
				feedbackId: 'service_copy_verified',
				options: {},
				style: { text: 'COPY ✓\nVERIFIED', color: WHITE, bgcolor: SCENE_OBSERVED },
			},
			{
				feedbackId: 'service_copy_failed',
				options: {},
				style: { text: 'COPY\nCHECK', color: WHITE, bgcolor: SCENE_UNVERIFIED },
			},
			{ feedbackId: 'operation_progress', options: { role: 'copy', slot: 'walkIn' } },
		],
	}
	presets.service_cancel_workflow = {
		type: 'simple',
		name: 'SCENE WORKFLOW | Cancel editing / return to RECALL',
		keywords: ['cancel', 'recall', 'copy'],
		style: { text: 'CANCEL\nRECALL', size: 'auto', color: WHITE, bgcolor: UNKNOWN, show_topbar: false },
		steps: [{ down: [{ actionId: 'serviceCancelWorkflow', options: {} }], up: [] }],
		feedbacks: [],
	}
	presets.service_store_mixer = {
		type: 'simple',
		name: 'STORE MIXER | Select and confirm multiple destinations',
		keywords: ['store', 'mixer', 'partial'],
		style: { text: 'STORE\nMIXER', size: 'auto', color: WHITE, bgcolor: STORE, show_topbar: false },
		steps: [{ down: [{ actionId: 'serviceStoreButton', options: {} }], up: [] }],
		feedbacks: [
			{
				feedbackId: 'service_store_control_select',
				options: {},
				style: { text: 'CANCEL\nSTORE', color: WHITE, bgcolor: MUTED },
			},
			{
				feedbackId: 'service_store_control_confirm',
				options: {},
				style: { text: 'CONFIRM\nSTORE', color: DARK, bgcolor: CAUTION },
			},
			...(['reading', 'storing', 'verifying', 'stored', 'failed'] as const).map((phase) => ({
				feedbackId: 'service_store_phase' as const,
				options: { phase },
				style: {
					text:
						phase === 'stored'
							? 'STORED\nPARTIAL'
							: phase === 'failed'
								? 'STORE\nCHECK'
								: phase === 'reading'
									? 'READING'
									: phase.toUpperCase(),
					color: WHITE,
					bgcolor: phase === 'stored' ? SCENE_OBSERVED : phase === 'failed' ? SCENE_UNVERIFIED : STORE,
				},
			})),
			{ feedbackId: 'operation_progress', options: { role: 'store', slot: 'walkIn' } },
		],
	}
	presets.service_fade = {
		type: 'simple',
		name: 'SET CROSSFADE DURATION | Select scenes, preset or custom',
		keywords: ['fade', 'crossfade', 'scene'],
		style: { text: 'SET\nCROSSFADE\nDURATION', size: 'auto', color: WHITE, bgcolor: 0x286e7a, show_topbar: false },
		steps: [{ down: [{ actionId: 'serviceFadeButton', options: {} }], up: [] }],
		feedbacks: [{ feedbackId: 'operation_progress', options: { role: 'fade', slot: 'walkIn' } }],
	}
	presets.service_undo_scene = {
		type: 'simple',
		name: 'UNDO | Last verified scene edit (press twice)',
		keywords: ['undo', 'scene', 'restore'],
		style: { text: 'UNDO\nNOT AVAILABLE', size: 'auto', color: WHITE, bgcolor: UNKNOWN, show_topbar: false },
		steps: [{ down: [{ actionId: 'undoSceneWrite', options: {} }], up: [] }],
		feedbacks: [{ feedbackId: 'scene_undo_state', options: {} }],
	}
	presets.service_copy_summary = {
		type: 'simple',
		name: 'COPY | Source → Destinations display',
		keywords: ['copy', 'status'],
		style: { text: '$(this:gld_service_prompt)', size: 'auto', color: WHITE, bgcolor: SYNC, show_topbar: false },
		steps: [],
		feedbacks: [],
	}
	sections.push({
		id: 'service_workflow',
		name: 'Scene Workflow | Recall, Copy, Store & Crossfade',
		definitions: [
			{
				id: 'service_smart_buttons',
				name: 'SMART SCENE SLOTS — Recall / Copy / Store / Crossfade',
				description:
					'Normal press recalls. Copy, Store and Crossfade reuse these slots for selection without recall. Add all ten in order to access the complete crossfade duration menu.',
				type: 'simple',
				presets: serviceIds,
			},
			{
				id: 'service_controls',
				name: 'SCENE COMMANDS — Copy / Store / Crossfade',
				description:
					'COPY SCENE → source slot → select one or more destinations → yellow COPY to confirm within 20 seconds. Red Store button cancels. STORE MIXER → toggle destinations → yellow STORE to confirm partial overwrite within 20 seconds. Red Copy cancels. Green verified result or teal Undo in initial selection opens yellow Undo confirmation; opposite key cancels. CROSSFADE: select scenes, confirm selection, then choose a preset or adjust custom time and Apply (additional durations require opt-in).',
				type: 'simple',
				presets: [
					'service_copy_summary',
					'service_begin_copy',
					'service_cancel_workflow',
					'service_store_mixer',
					'service_fade',
					'service_undo_scene',
				],
			},
		],
	})

	const inputs = [] as Array<{ id: string; name: string; description: string; type: 'simple'; presets: string[] }>
	for (let n = 1; n <= 48; n++) {
		inputs.push({
			id: `input_${n}`,
			name: `Input ${n}`,
			description: 'Mute toggle and 1 dB fader adjustments',
			type: 'simple',
			presets: addControl('input', n, `CH ${n}`),
		})
	}
	sections.push({ id: 'inputs_all', name: 'Inputs 1–48', definitions: inputs })

	const dcas = [] as Array<{ id: string; name: string; description: string; type: 'simple'; presets: string[] }>
	for (let n = 1; n <= 16; n++) {
		dcas.push({
			id: `dca_${n}`,
			name: `DCA ${n}`,
			description: 'Mute toggle and 1 dB fader adjustments',
			type: 'simple',
			presets: addControl('dca', n, `DCA ${n}`),
		})
	}
	sections.push({ id: 'dcas_all', name: 'DCAs 1–16', definitions: dcas })

	const mainLabel = self.config.mainOutputLabel?.trim() || 'Main LCR'
	const subLabel = self.config.subOutputLabel?.trim() || 'SUB'
	sections.push({
		id: 'masters',
		name: 'Main / SUB',
		definitions: [
			{
				id: 'main_master',
				name: mainLabel,
				description: 'Mute toggle with feedback and 1 dB adjustments. Requires verified Main MIDI mix mapping.',
				type: 'simple',
				presets: addControl('main', 1, mainLabel),
			},
			{
				id: 'sub_master',
				name: subLabel,
				description: 'Mute toggle with feedback and 1 dB adjustments. Requires verified SUB MIDI mix mapping.',
				type: 'simple',
				presets: addControl('sub', 1, subLabel),
			},
		],
	})

	// One category for 200 scene presets, preserving all existing scene preset IDs.
	const sceneIds: string[] = []
	for (let scene = 1; scene <= 200; scene++) {
		const id = `scene_${scene}`
		presets[id] = {
			type: 'simple',
			name: `Recall scene ${scene}`,
			style: { text: `SCENE\n${scene}`, size: 'auto', color: WHITE, bgcolor: SCENE, show_topbar: false },
			steps: [{ down: [{ actionId: 'recallScene', options: { scene } }], up: [] }],
			feedbacks: [
				{
					feedbackId: 'scene_active',
					options: { scene },
					style: { text: `RECALLED\n${scene}`, color: WHITE, bgcolor: SCENE_OBSERVED },
				},
				{
					feedbackId: 'scene_requested',
					options: { scene },
					style: { text: `WAITING\n${scene}`, color: WHITE, bgcolor: SCENE_REQUESTED },
				},
				{
					feedbackId: 'scene_unverified',
					options: { scene },
					style: { text: `UNVERIFIED\n${scene}`, color: WHITE, bgcolor: SCENE_UNVERIFIED },
				},
			],
		}
		sceneIds.push(id)
	}
	sections.push({
		id: 'scenes_all',
		name: 'Scenes 1–200',
		definitions: [
			{
				id: 'scenes_recall',
				name: 'Recall a scene',
				description:
					'Green = GLD reported recall; blue = requested; red = unverified; brown = unknown. Scene Recall action also supports 201–500.',
				type: 'simple',
				presets: sceneIds,
			},
		],
	})

	presets.sync_now = {
		type: 'simple',
		name: 'Refresh fader + mute synchronization',
		style: { text: 'SYNC ALL', size: 'auto', color: WHITE, bgcolor: SYNC, show_topbar: false },
		steps: [{ down: [{ actionId: 'experimentalRead', options: {} }], up: [] }],
		feedbacks: [{ feedbackId: 'operation_progress', options: { role: 'sync', slot: 'walkIn' } }],
	}
	presets.refresh_channel_names = {
		type: 'simple',
		name: 'GLD — Refresh input and DCA names (read only)',
		style: { text: 'REFRESH NAMES\nNOT READ', size: 'auto', color: WHITE, bgcolor: SYNC, show_topbar: false },
		steps: [{ down: [{ actionId: 'refreshChannelNames', options: {} }], up: [] }],
		feedbacks: [{ feedbackId: 'channel_display', options: { kind: 'input', index: 1, role: 'refresh' } }],
	}
	presets.mixer_health = {
		type: 'simple',
		name: 'GLD Health — Connection status',
		style: { text: 'GLD HEALTH', size: 'auto', color: WHITE, bgcolor: UNKNOWN, show_topbar: false },
		steps: [{ down: [{ actionId: 'healthRefresh', options: {} }], up: [] }],
		feedbacks: [{ feedbackId: 'mixer_health', options: {} }],
	}
	// Offline styling is additive; existing installed fader presets require adding this feedback manually.
	for (const [id, preset] of Object.entries(presets)) {
		if (
			preset &&
			'feedbacks' in preset &&
			'style' in preset &&
			preset.type === 'simple' &&
			/^(ch\d+_|dca_\d+_|named_|scene_\d+$)/.test(id)
		)
			preset.feedbacks.push({
				feedbackId: 'mixer_offline',
				options: {},
				style: { bgcolor: 0x96333b, color: WHITE, text: `${preset.style.text}\nOFFLINE` },
			})
	}
	presets.dev134_audit = {
		type: 'simple',
		name: 'Verify live state against saved scene (read only)',
		style: { text: 'VERIFY\nLIVE', size: 'auto', color: WHITE, bgcolor: SYNC, show_topbar: false },
		steps: [{ down: [{ actionId: 'auditSelectedScene', options: { scene: 59 } }], up: [] }],
		feedbacks: [],
	}
	presets.dev126_full_snapshot = {
		type: 'simple',
		name: 'Full mapped-state audit (read only)',
		style: { text: 'FULL\nAUDIT', size: 'auto', color: WHITE, bgcolor: SYNC, show_topbar: false },
		steps: [{ down: [{ actionId: 'diagnosticFullSnapshot', options: { baselineScene: 58, oracleScene: 0 } }], up: [] }],
		feedbacks: [],
	}
	sections.push({
		id: 'utilities',
		name: 'Utilities',
		definitions: [
			{
				id: 'sync_controls',
				name: 'Mixer utilities',
				description:
					'Connection health and optional read-only refresh controls. The live connection normally keeps mixer state current.',
				type: 'simple',
				presets: ['mixer_health', 'sync_now', 'refresh_channel_names'],
			},
		],
	})

	self.setPresetDefinitions(sections, presets)
}
