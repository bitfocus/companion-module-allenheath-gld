import type ModuleInstance from './main.js'
import { SERVICE_SLOTS, serviceSlotLabel } from './service-layout.js'
import { channelNameValues, NAME_TARGETS, CHANNEL_CATALOG_UNAVAILABLE } from './channel-names.js'

export type VariablesSchema = {
  [key: string]: string
}

export function UpdateVariableDefinitions(self: ModuleInstance): void {
  const definitions: Record<string, { name: string }> = {}
  definitions.gld_channel_catalog={name:'Verified input channel catalog (JSON; check capture timestamp and name status)'};
  definitions.gld_channel_names_status={name:'Live input/DCA name read status'};
  for(const s of SERVICE_SLOTS)definitions[`service_${s.id}_label`]={name:`${s.label} slot custom label`};
  for(const t of NAME_TARGETS)for(let i=1;i<=t.count;i++){
    definitions[`${t.kind}_${i}_name`]={name:`${t.kind} ${i} actual mixer name (empty if unknown or blank)`};
    definitions[`${t.kind}_${i}_label`]={name:`${t.kind} ${i} display label (numeric fallback)`};
  }

  definitions['gld_health_status'] = {name:'GLD health status (MIDI link and last readback)'}
  definitions['gld_health_detail'] = {name:'GLD health details / readback age'}
  definitions['gld_last_sync_coverage'] = {name:'Last validated AH-Net response coverage'}
  definitions['gld_scene_current'] = { name: 'Last GLD-reported scene number (unknown without MIDI bank + program)' }
  definitions['gld_scene_last_requested'] = { name: 'Last scene requested by Companion this connection' }
  definitions['gld_scene_status'] = { name: 'Scene status: unknown / requested / observed / unverified' }
  definitions['gld_scene_bank'] = { name: 'Last incoming GLD MIDI scene bank (0-3)' }
  definitions['gld_scene_button_last'] = { name: 'Last scene for service buttons (sent or mixer MIDI)' }
  definitions['gld_scene_button_source'] = { name: 'Last scene source: sent / mixer / unknown' }

  definitions['gld_undo_status'] = {name:'Undo status (same-session verified Copy / Store)'}
  definitions['gld_undo_message'] = {name:'Undo status detail'}
  definitions['gld_copy_status'] = { name: 'Copy status: idle / running / verified / failed' }
  definitions['gld_copy_source'] = { name: 'Last copy source scene number' }
  definitions['gld_copy_destination'] = { name: 'Last copy destination scene number' }
  definitions['gld_copy_message'] = { name: 'Last copy result or error message' }

  definitions['gld_service_store_progress'] = { name: 'Partial Store live read progress' }
  definitions['gld_service_store_status'] = { name: 'Partial Store workflow status' }
  definitions['gld_service_store_destination'] = { name: 'Partial Store destination' }
  definitions['gld_service_mode'] = { name: 'Service buttons current mode (recall/copy/store)' }
  definitions['gld_service_prompt'] = { name: 'Current instructions for service button presses' }
  definitions['gld_service_arm_status'] = { name: 'Service-copy arm status' }
  definitions['gld_selected_copy_source'] = { name: 'Selected copy source scene' }
  definitions['gld_selected_copy_destination'] = { name: 'Selected copy destination scene(s)' }
  definitions['gld_selected_copy_summary'] = { name: 'Copy selection: source → destinations' }

  definitions['gld_connection_state'] = {
    name: 'GLD-80 connection state',
  }

  definitions['gld_recall_sync_label'] = {name:'Recall readback progress (valid responses, not recall confirmation)'}
  definitions['gld_sync_state'] = {
    name: 'GLD-80 fader synchronization state',
  }

  definitions['gld_ahnet_state_16b4'] = { name: 'AH-Net state parameter 0x16B4 (unmapped; read-only)' }

  definitions['gld_mutes_known'] = { name: 'Known mute states (AH-Net or MIDI, 0-66)' }
  definitions['gld_mute_sync_status'] = { name: 'Mute synchronization coverage' }

  definitions['gld_faders_known'] = {
    name: 'GLD-80 input faders with observed MIDI or calibrated AH-Net positions (0-48; excludes commanded estimates)',
  }

  for (let channel = 1; channel <= 48; channel++) {
    definitions[`input_${channel}_db`] = {
      name: `Input ${channel} AH-Net fader level (dB)`,
    }

    definitions[`input_${channel}_status`] = {
      name: `Input ${channel} AH-Net reading status`,
    }

    definitions[`input_${channel}_midi_preview`] = {
      name: `Input ${channel} proposed MIDI position (preview only)`,
    }

    definitions[`input_${channel}_sync_status`] = {
      name: `Input ${channel} synchronization preview status`,
    }

    definitions[`input_${channel}_midi_known`] = {
      name: `Input ${channel} MIDI cached position`,
    }

    definitions[`input_${channel}_live_db`] = {
      name: `Input ${channel} estimated live fader level (dB)`,
    }

    definitions[`input_${channel}_midi_difference`] = {
      name: `Input ${channel} AH-Net vs MIDI difference`,
    }
  }

  for (let i=1;i<=48;i++) definitions[`input_${i}_mute`] = {name:`Input ${i} mute state (AH-Net/MIDI confirmed)`}
  for (let i=1;i<=16;i++) definitions[`dca_${i}_mute`] = {name:`DCA ${i} mute state (AH-Net/MIDI confirmed)`}
  definitions['main_1_mute'] = {name:'Main LCR mute state (AH-Net/MIDI confirmed)'}
  definitions['sub_1_mute'] = {name:'SUB mute state (AH-Net/MIDI confirmed)'}
  self.setVariableDefinitions(definitions)

  const initialValues: Record<string, string> = {
    ...channelNameValues(),gld_channel_names_status:'NOT READ',gld_channel_catalog:CHANNEL_CATALOG_UNAVAILABLE,
    ...Object.fromEntries(SERVICE_SLOTS.map(s=>[`service_${s.id}_label`,serviceSlotLabel(self.config,s.id)])),
    gld_health_status:'GLD OFFLINE',gld_health_detail:'No MIDI link',gld_last_sync_coverage:'—',
    gld_scene_current: 'unknown',
    gld_scene_last_requested: 'none',
    gld_scene_status: 'unknown',
    gld_scene_bank: 'unknown',
    gld_scene_button_last: 'unknown',
    gld_scene_button_source: 'unknown',
    gld_copy_status: 'idle',
    gld_copy_source: 'none',
    gld_copy_destination: 'none',
    gld_copy_message: 'No scene copy attempted',
    gld_service_store_status: 'idle',
    gld_service_store_progress: '—',
    gld_service_store_destination: 'none',
    gld_service_mode: 'recall',
    gld_service_prompt: 'RECALL — select a scene',
    gld_service_arm_status: 'safe',
    gld_selected_copy_source: 'NOT SET',
    gld_selected_copy_destination: 'NOT SET',
    gld_selected_copy_summary: '— → —',
    gld_connection_state: 'disconnected',
    gld_ahnet_state_16b4: 'unknown',
    gld_sync_state: 'not synchronized',
    gld_recall_sync_label: 'NOT SYNCED',
    gld_faders_known: '0',
    gld_mutes_known: '0',
    gld_mute_sync_status: '0/66 AH-Net/MIDI confirmed; remaining unknown',
  }

  for (let channel = 1; channel <= 48; channel++) {
    initialValues[`input_${channel}_db`] = 'N/A'
    initialValues[`input_${channel}_status`] = 'unavailable'
    initialValues[`input_${channel}_midi_preview`] = 'N/A'
    initialValues[`input_${channel}_sync_status`] = 'unavailable'
    initialValues[`input_${channel}_midi_known`] = 'N/A'
    initialValues[`input_${channel}_live_db`] = 'unknown'
    initialValues[`input_${channel}_midi_difference`] = 'N/A'
  }

  for (let i=1;i<=48;i++) initialValues[`input_${i}_mute`] = 'unknown'
  for (let i=1;i<=16;i++) initialValues[`dca_${i}_mute`] = 'unknown'
  initialValues['main_1_mute'] = 'unknown'
  initialValues['sub_1_mute'] = 'unknown'
  self.setVariableValues(initialValues)
}
