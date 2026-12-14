import tseslint from 'typescript-eslint'

// Regras que pegam bugs reais. O estilo fica com o Prettier.
export default tseslint.config(
  { ignores: ['dist/**', 'build/**', 'node_modules/**', 'docs/**'] },
  {
    files: ['server/**/*.ts', 'web/**/*.tsx', 'web/**/*.ts', 'tests/**/*.ts'],
    extends: [tseslint.configs.base],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: false }],
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' },
      ],
      'no-debugger': 'error',
      eqeqeq: ['error', 'smart'],
    },
  },
  // node:test registra cada test() na partida; não há promessa a aguardar.
  { files: ['tests/**/*.ts'], rules: { '@typescript-eslint/no-floating-promises': 'off' } },
)
