import { Regex, type SomeCompanionConfigField } from '@companion-module/base'
import { SERVICE_SLOTS, serviceSlotLabel, type ServiceSlotId } from './service-layout.js'

import { normalizeVariableTemplate } from './dynamic-labels.js'

export type ModuleConfig = {
	enableExperimentalFade?: boolean
	protectedReadback?: boolean
	protectedSceneCopy?: boolean
	autoChannelNames?: boolean
	protectedScenes?: string
	selectionTimeoutSeconds?: number
	mainOutputLabel?: string
	subOutputLabel?: string
	mainMixIndex?: number
	subMixIndex?: number
	blankStoreTemplate?: number
	enableServicePartialStore?: boolean
	recallSettleMs?: number
	service_walkIn?: string | number
	service_song1?: string | number
	service_song2?: string | number
	service_song3?: string | number
	service_hosting?: string | number
	service_message?: string | number
	service_endHost?: string | number
	service_walkOut?: string | number
	service_extra1?: string | number
	service_extra2?: string | number
	host: string
	port: number
	midiChannel: number
	enableExperimentalRead: boolean
	confirmExperimentalRead?: boolean
	enableMixMixerReadback?: boolean
	autoSceneReadback?: boolean
	enableReadOnlyCacheInit?: boolean
	enableSnapshotRelative?: boolean
	autoConnectReadback?: boolean
} & Partial<Record<`service_label_${ServiceSlotId}` | `service_dynamic_${ServiceSlotId}`, string>>

// Shared by init and configUpdated so saved settings cannot silently disappear.
export function normalizeRecallDelay(value: unknown): number {
	const n = Number(value ?? 500)
	return Number.isFinite(n) ? Math.max(500, Math.min(10000, Math.round(n))) : 500
}
function normalizeTemplate(value: unknown): number {
	const n = Number(value ?? 0)
	return Number.isInteger(n) && n >= 1 && n <= 500 ? n : 0
}
export function normalizeConfig(config: ModuleConfig): ModuleConfig {
	return {
		enableExperimentalFade: config.enableExperimentalFade === true,
		protectedReadback: config.protectedReadback !== false,
		protectedSceneCopy: config.protectedReadback !== false,
		autoChannelNames: config.autoChannelNames ?? true,
		...Object.fromEntries(
			SERVICE_SLOTS.map((s) => [
				`service_dynamic_${s.id}`,
				normalizeVariableTemplate(config[`service_dynamic_${s.id}`]),
			]),
		),
		...Object.fromEntries(SERVICE_SLOTS.map((s) => [`service_label_${s.id}`, serviceSlotLabel(config, s.id)])),
		protectedScenes: String(config.protectedScenes ?? ''),
		selectionTimeoutSeconds: normalizeSelectionTimeout(config.selectionTimeoutSeconds),
		enableServicePartialStore: config.enableServicePartialStore ?? true,
		blankStoreTemplate: normalizeTemplate(config.blankStoreTemplate),
		recallSettleMs: normalizeRecallDelay(config.recallSettleMs),
		service_walkIn: String(config.service_walkIn ?? 0),
		service_song1: String(config.service_song1 ?? 0),
		service_song2: String(config.service_song2 ?? 0),
		service_song3: String(config.service_song3 ?? 0),
		service_hosting: String(config.service_hosting ?? 0),
		service_message: String(config.service_message ?? 0),
		service_endHost: String(config.service_endHost ?? 0),
		service_walkOut: String(config.service_walkOut ?? 0),
		service_extra1: String(config.service_extra1 ?? 0),
		service_extra2: String(config.service_extra2 ?? 0),
		mainOutputLabel: config.mainOutputLabel ?? 'Main',
		subOutputLabel: config.subOutputLabel ?? 'SUB',
		mainMixIndex: config.mainMixIndex ?? 0,
		subMixIndex: config.subMixIndex ?? 0,
		host: String(config.host ?? '').trim(),
		port: config.port ?? 51325,
		midiChannel: config.midiChannel ?? 1,
		enableExperimentalRead: config.protectedReadback !== false,
		autoSceneReadback: config.autoSceneReadback ?? true,
		enableReadOnlyCacheInit: config.enableReadOnlyCacheInit ?? true,
		enableSnapshotRelative: config.enableSnapshotRelative ?? true,
		autoConnectReadback: config.autoConnectReadback ?? true,
		confirmExperimentalRead: config.protectedReadback !== false,
		enableMixMixerReadback: config.enableMixMixerReadback ?? true,
	}
}

export function normalizeSelectionTimeout(value: unknown): number {
	const n = Number(value ?? 60)
	return Number.isFinite(n) ? Math.max(15, Math.min(300, Math.round(n))) : 60
}
export function parseProtectedScenes(value: unknown): Set<number> | undefined {
	if (value != null && typeof value !== 'string' && typeof value !== 'number') return undefined
	const raw = String(value ?? '').trim()
	if (!raw || raw === '0') return new Set()
	const parts = raw.split(',').map((x) => x.trim())
	if (parts.some((x) => !/^([1-9]\d{0,2})$/.test(x) || Number(x) > 500)) return undefined
	return new Set(parts.map(Number))
}
export function GetConfigFields(): SomeCompanionConfigField[] {
	return [
		{ type: 'textinput', id: 'host', label: 'Mixer IP address', width: 8, default: '', regex: Regex.IP },
		{ type: 'number', id: 'port', label: 'MIDI TCP port', width: 4, min: 1, max: 65535, default: 51325 },
		{ type: 'number', id: 'midiChannel', label: 'MIDI channel (1–16)', width: 4, min: 1, max: 16, default: 1 },
		{
			type: 'static-text',
			id: 'networkHelp',
			label: 'Network connection',
			width: 12,
			value:
				'Use the mixer IP, MIDI port 51325 and channel 1 unless changed on the console. AH-Net TCP 51321 and UDP heartbeat ports are automatic. Wired Ethernet is recommended.',
		},
		{
			type: 'checkbox',
			id: 'protectedReadback',
			label: 'Enable live mixer state and scene operations (recommended ON)',
			width: 12,
			default: true,
		},
		{
			type: 'static-text',
			id: 'protectionHelp',
			label: 'Protected connection',
			width: 12,
			value:
				'Persistent MIDI and AH-Net with UDP heartbeat. Normal operations have no cooldown. A 35-second guard applies only to new sessions. OFF enables MIDI-only mode. Serious faults pause AH-Net; inspect the console before recovery. Scene writes are never automatically retried.',
		},
		{
			type: 'static-text',
			id: 'syncHelp',
			label: 'Synchronization and controls',
			width: 12,
			value:
				'Keep the following synchronization options enabled for normal operation. Verified live feedback drives relative controls and mute toggles; unknown states remain blocked. Unconfirmed relative commands are provisional for at most 45 seconds.',
		},
		{
			type: 'checkbox',
			id: 'autoConnectReadback',
			label: 'Sync on connection and reconnection (recommended ON)',
			width: 12,
			default: true,
		},
		{
			type: 'checkbox',
			id: 'autoSceneReadback',
			label: 'Sync after scene recall (recommended ON)',
			width: 12,
			default: true,
		},
		{
			type: 'checkbox',
			id: 'enableReadOnlyCacheInit',
			label: 'Initialize fader positions from verified reads (recommended ON)',
			width: 12,
			default: true,
		},
		{
			type: 'checkbox',
			id: 'enableSnapshotRelative',
			label: 'Allow Raise/Lower from synchronized positions (recommended ON)',
			width: 12,
			default: true,
		},
		{
			type: 'checkbox',
			id: 'enableMixMixerReadback',
			label: 'Sync Main/SUB fader levels (recommended ON for mapped outputs)',
			width: 12,
			default: true,
		},
		{
			type: 'number',
			id: 'recallSettleMs',
			label: 'Recall settling delay (ms)',
			width: 6,
			min: 500,
			max: 10000,
			default: 500,
		},
		{
			type: 'static-text',
			id: 'settleHelp',
			label: 'Recall timing',
			width: 12,
			value:
				'500 ms is recommended. This delays state refresh, not scene recall. Increase for longer crossfades (e.g. 2000 ms for a 2-second fade).',
		},
		{
			type: 'static-text',
			id: 'outputHelp',
			label: 'Named output mapping',
			width: 12,
			value:
				'Use 0 to disable an output. Enter only the mix numbers verified for your console; do not assume a universal Main or SUB mapping. Labels do not change routing. Verify with PA isolated.',
		},
		{ type: 'textinput', id: 'mainOutputLabel', label: 'Main preset label', width: 6, default: 'Main' },
		{ type: 'textinput', id: 'subOutputLabel', label: 'SUB preset label', width: 6, default: 'SUB' },
		{
			type: 'number',
			id: 'mainMixIndex',
			label: 'Main MIDI mix number (0=disabled)',
			width: 6,
			min: 0,
			max: 20,
			default: 0,
		},
		{
			type: 'number',
			id: 'subMixIndex',
			label: 'SUB MIDI mix number (0=disabled)',
			width: 6,
			min: 0,
			max: 20,
			default: 0,
		},
		{
			type: 'static-text',
			id: 'storeHelp',
			label: 'Scene Store and blank destinations',
			width: 12,
			value:
				'Store uses 2,752 mapped live parameters (not native full Store). Existing scenes retain unmapped data and filters; blank scenes require a populated template outside the targets. Copy uses source data and filter. Writes are sequential, backed up and verified. Keep the mixer unchanged during Store; missing state blocks Store. Undo cannot return a new scene to blank. Back up the Show.',
		},
		{
			type: 'checkbox',
			id: 'enableServicePartialStore',
			label: 'Enable Store Mixer (partial scene reconstruction)',
			width: 12,
			default: true,
		},
		{
			type: 'number',
			id: 'blankStoreTemplate',
			label: 'Blank Store template scene (0=disabled)',
			width: 12,
			min: 0,
			max: 500,
			default: 0,
		},
		{
			type: 'textinput',
			id: 'protectedScenes',
			label: 'Protected scene numbers (0 or blank = none; e.g. 10,20)',
			width: 8,
			default: '',
		},
		{
			type: 'number',
			id: 'selectionTimeoutSeconds',
			label: 'Scene workflow selection idle timeout (seconds)',
			width: 4,
			min: 15,
			max: 300,
			default: 60,
		},
		{
			type: 'static-text',
			id: 'protectionHelp',
			label: 'Scene protection',
			width: 12,
			value:
				'Protected scenes and the Store template can be recalled or copied from, but not overwritten. Invalid lists block writes. Back up the Show on your GLD. Undo data is held in memory and lost on restart. Undo uses the matching Copy/Store/Crossfade button or dedicated Undo; confirm within 20 seconds in the same session. See Help for recovery steps.',
		},
		{
			type: 'checkbox',
			id: 'enableExperimentalFade',
			label: 'Enable experimental crossfade durations (1s, 15s, custom ±0.5s)',
			width: 12,
			default: false,
		},
		{
			type: 'static-text',
			id: 'fadeHelp',
			label: 'Scene crossfade',
			width: 12,
			value:
				'None, ~3s, ~5s, ~10s and 20s are captured values. Extra presets and custom encoding require physical verification on a disposable scene. Enable only for validation; compare the duration shown on the mixer before live use.',
		},
		{
			type: 'checkbox',
			id: 'autoChannelNames',
			label: 'Keep input and DCA names updated (recommended ON)',
			width: 12,
			default: true,
		},
		{
			type: 'static-text',
			id: 'channelNameHelp',
			label: 'Mixer channel names',
			width: 12,
			value:
				'Uses live subscriptions and cached names for 48 inputs and 16 DCAs. Unknown names use channel numbers. Refresh Names is available in Utilities. Names do not change channel assignments.',
		},
		{
			type: 'static-text',
			id: 'serviceSceneHelp',
			label: 'Scene slot assignments',
			width: 12,
			value:
				'Assign each slot a scene number (1–500; 0 disables) and a display label. Labels do not rename mixer scenes. Copy: select source, then targets; Store: select targets; Crossfade: select targets and choose duration. Confirm yellow; the other command cancels. Selection never recalls.',
		},
		{
			type: 'static-text',
			id: 'dynamicLabelHelp',
			label: 'Optional dynamic scene labels',
			width: 12,
			value:
				'For a live title, edit the smart scene button’s Operation progress feedback → Dynamic label (optional), and enter a Companion variable such as $(connection:variable). Copy/Store/Crossfade use the configured static slot label. Existing dynamic labels migrate where possible; see Help.',
		},
		...SERVICE_SLOTS.flatMap((slot, index): SomeCompanionConfigField[] => [
			{
				type: 'textinput',
				id: `service_${slot.id}`,
				label: `Scene slot ${index + 1} — mixer scene number (0=disabled)`,
				width: 6,
				default: '0',
			},
			{
				type: 'textinput',
				id: `service_label_${slot.id}`,
				label: `Scene slot ${index + 1} — button label`,
				width: 6,
				default: slot.label,
			},
		]),
	]
}
