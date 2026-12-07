// Heft's lint plugin (@rushstack/heft-lint-plugin 1.4.2) runs ESLint during
// `heft build`. With ESLint 9+ it loads eslint.config.js and rejects
// .eslintrc.js. This project depends on ESLint 10, so the flat config is
// the form the plugin will actually run.
//
// @rushstack/eslint-patch's modern-module-resolution patch only accepts
// ESLint 6-9. This package already depends on @rushstack/eslint-config
// directly, so the plugins resolve without the patch.

// typescript-eslint 8.56 loads the classic compiler API from `typescript`.
// This package's `typescript` dependency is 7.1, which does not export that API.
require('./config/register-classic-typescript.cjs');

const path = require('node:path');
const oxlint = require('eslint-plugin-oxlint');
const nodeProfile = require('@rushstack/eslint-config/flat/profile/node');
const { commonNamingConventionSelectors } = require('@rushstack/eslint-config/flat/profile/_common');
const { expandNamingConventionSelectors } = require('@rushstack/eslint-config/flat/profile/_macros');

// src/types.ts is the published declaration surface (lib/index.d.ts imports it).
// Those interface names shipped before the Rush Stack "I" prefix. Renaming them
// would change the .d.ts API, so this file keeps every other naming selector
// and only drops the interface prefix requirement.
const publishedTypeNamingSelectors = commonNamingConventionSelectors.map((block) => {
  if (block.selectors.length === 1 && block.selectors[0] === 'interface') {
    const rest = { ...block };
    delete rest.custom;
    return rest;
  }
  return block;
});

/** @type {import('eslint').Linter.Config[]} */
module.exports = [
  ...nodeProfile,
  {
    files: ['**/*.ts', '**/*.tsx'],
    languageOptions: {
      parserOptions: {
        // Resolved relative to this file. Heft also injects tsconfigRootDir,
        // but the CLI needs it so `eslint .` can build the type-aware program.
        tsconfigRootDir: __dirname
      }
    }
  },
  // Last, so these severities win over the Rush Stack profile. Native rules
  // come from .oxlintrc.json. The @rushstack rules are not in
  // eslint-plugin-oxlint's map; Oxlint runs them through JS plugins.
  //
  // Still enforced here, because Oxlint does not run them:
  // @typescript-eslint/naming-convention, @typescript-eslint/member-ordering,
  // @typescript-eslint/typedef, require-atomic-updates, strict, no-octal,
  // no-octal-escape, and base no-implied-eval. The plugin only turns off
  // @typescript-eslint/no-implied-eval, which this profile does not enable,
  // and Oxlint did not report setTimeout("...") in a spot check.
  ...oxlint.buildFromOxlintConfigFile(path.join(__dirname, '.oxlintrc.json')),
  {
    files: ['**/*.ts', '**/*.tsx'],
    rules: {
      '@rushstack/no-new-null': 'off',
      '@rushstack/prefer-ecmascript-private-members': 'off',
      '@rushstack/typedef-var': 'off',
      '@rushstack/hoist-jest-mock': 'off',
      '@rushstack/security/no-unsafe-regexp': 'off',
      // Oxlint enforces the replacement, eslint/no-object-constructor.
      'no-new-object': 'off',
      // Oxlint reports this as typescript/dot-notation, with the same
      // allowPattern. eslint-plugin-oxlint only switches off the
      // @typescript-eslint name, which this profile does not enable.
      'dot-notation': 'off'
    }
  },
  {
    files: ['src/types.ts'],
    rules: {
      '@typescript-eslint/naming-convention': [
        'warn',
        ...expandNamingConventionSelectors(publishedTypeNamingSelectors)
      ]
    }
  }
];
