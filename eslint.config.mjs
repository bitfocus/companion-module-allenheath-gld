import { generateEslintConfig } from '@companion-module/tools/eslint/config.mjs'

const baseConfig = await generateEslintConfig({ enableTypescript: true })

export default [
	...[baseConfig].flat(),
	{
		files: ['test/**/*.mjs'],
		rules: {
			'n/no-unpublished-import': 'off',
		},
	},
]
