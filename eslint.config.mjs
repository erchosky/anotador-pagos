import nextCoreWebVitals from 'eslint-config-next/core-web-vitals';

/**
 * Flat config. `eslint-config-next` ships flat configs directly in v16, so no
 * `FlatCompat` bridge is needed (and the bridge does not survive the plugin
 * graph in this version).
 */
const config = [
  {
    ignores: [
      '.next/**',
      'node_modules/**',
      'coverage/**',
      'playwright-report/**',
      'test-results/**',
      '.uploads/**',
      'next-env.d.ts',
      // Worktrees of other sessions are full copies of the repo.
      '.claude/**',
    ],
  },
  ...nextCoreWebVitals,
  {
    rules: {
      // Money is only ever formatted through @/shared/money (ADR-007).
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.object.name='console'][callee.property.name!=/^(warn|error)$/]",
          message: 'Use the structured logger from @/shared/logging instead of console.',
        },
        {
          selector: "MemberExpression[property.name='toFixed']",
          message: 'Format money with formatMoney() from @/shared/money, never toFixed().',
        },
        {
          selector: "NewExpression[callee.object.name='Intl'][callee.property.name='NumberFormat']",
          message: 'Format money and percentages through @/shared/money.',
        },
      ],
    },
  },
  {
    // The money module is the one place allowed to do the formatting itself.
    files: ['src/shared/money/**', 'src/shared/dates/**'],
    rules: { 'no-restricted-syntax': 'off' },
  },
  {
    files: ['scripts/**', 'tests/**'],
    rules: { 'no-restricted-syntax': 'off' },
  },
];

export default config;
