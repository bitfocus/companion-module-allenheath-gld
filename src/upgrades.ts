import type { CompanionStaticUpgradeScript } from '@companion-module/base'
import type { ModuleConfig } from './config.js'
import { SERVICE_SLOTS } from './service-layout.js'
import { normalizeVariableTemplate } from './dynamic-labels.js'

// Preserve the original variable expression, not its currently resolved value.
// A user-supplied new feedback option always wins. Keep legacy config data so
// freshly placed presets can also inherit it if it remains in saved settings.
export const UpgradeScripts: CompanionStaticUpgradeScript<ModuleConfig>[] = [
	(
		context: Parameters<CompanionStaticUpgradeScript<ModuleConfig>>[0],
		props: Parameters<CompanionStaticUpgradeScript<ModuleConfig>>[1],
	): ReturnType<CompanionStaticUpgradeScript<ModuleConfig>> => {
		const config = props.config ?? context.currentConfig
		const updatedFeedbacks = props.feedbacks.flatMap((feedback) => {
			if (feedback.feedbackId !== 'operation_progress') return []
			const role = feedback.options.role,
				slot = feedback.options.slot,
				existing = feedback.options.dynamicLabel
			if (role?.isExpression !== false || role.value !== 'slot' || slot?.isExpression !== false) return []
			if (existing && (existing.isExpression || existing.value !== '')) return []
			const id = SERVICE_SLOTS.find((s) => s.id === slot.value)?.id
			if (!id) return []
			const template = normalizeVariableTemplate(config[`service_dynamic_${id}`])
			if (!template) return []
			return [
				{
					...feedback,
					options: { ...feedback.options, dynamicLabel: { isExpression: false as const, value: template } },
				},
			]
		})
		return { updatedConfig: null, updatedActions: [], updatedFeedbacks }
	},
]
