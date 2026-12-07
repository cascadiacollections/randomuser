'use strict';

/**
 * Loads the classic compiler when a tool imports the `typescript` package root.
 *
 * The `typescript` dependency is 7.1.1-rc. That package's root export is only
 * `{ version }`. The compiler API is `typescript/sync` (and the other
 * `typescript/*` entry points). typescript-eslint 8.56, ts-api-utils, and
 * Heft's lint plugin still import `typescript` and expect `createProgram` /
 * `SyntaxKind` / `TypeFlags`. API Extractor 7.60.1 ships its own
 * typescript@6.0.3 and is not redirected.
 *
 * typescript-eslint 8.56 declares `typescript@>=4.8.4 <6.0.0`, so the classic
 * pin is 5.9.3, nested under @randomuser/typescript-classic. Nesting keeps
 * its `tsc` bin from replacing the TypeScript 7.1 binary.
 *
 * Subpath imports (`typescript/package.json`, `typescript/sync`, `typescript/bin/tsc`)
 * stay on 7.1. `tsc` is the native 7.1 binary and does not load this module.
 */

const path = require('node:path');
const Module = require('node:module');

const HOOK_KEY = Symbol.for('randomuser.classicTypescriptHook');

if (!globalThis[HOOK_KEY]) {
  const classicRoot = path.dirname(require.resolve('@randomuser/typescript-classic/package.json'));
  const classicEntry = require.resolve('typescript', { paths: [classicRoot] });
  const nativeRoot = path.dirname(require.resolve('typescript/package.json'));
  if (path.dirname(path.dirname(classicEntry)) === nativeRoot || classicEntry.startsWith(nativeRoot + path.sep)) {
    throw new Error(
      'Failed to resolve the classic TypeScript compiler from @randomuser/typescript-classic. ' +
        'Expected typescript@5.9.3, but resolution reached the TypeScript 7.1 package.'
    );
  }

  const nativeEntry = path.join(nativeRoot, 'lib', 'version.cjs');
  const originalResolveFilename = Module._resolveFilename;

  Module._resolveFilename = function (request, parent, isMain, options) {
    // Package root only. `typescript/sync` and `typescript/package.json` stay
    // on 7.1. A nested compiler (API Extractor depends on typescript@6.0.3)
    // is left alone; only a resolution that lands on the 7.1 package is
    // redirected, because that package root has no classic compiler API.
    if (request === nativeRoot) {
      return classicEntry;
    }
    if (request === 'typescript') {
      const resolved = originalResolveFilename.call(this, request, parent, isMain, options);
      if (resolved === nativeEntry || resolved.startsWith(nativeRoot + path.sep)) {
        return classicEntry;
      }
      return resolved;
    }
    return originalResolveFilename.call(this, request, parent, isMain, options);
  };

  globalThis[HOOK_KEY] = true;
}
