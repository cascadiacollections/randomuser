// @ts-check
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const should = require('should');

const OXLINT_SCRIPT_URL = pathToFileURL(path.resolve(__dirname, '../config/run-script/oxlint.mjs')).href;

/**
 * Creates a workspace where `oxlint` is hoisted in a parent `node_modules`
 * directory (with no local `node_modules/.bin/oxlint` shim) and its JS CLI
 * entry point is not marked executable, matching Windows and hoisted installs.
 * @param {string} scriptSource
 * @param {string | Record<string, string>} [bin]
 */
function createHoistedWorkspace(scriptSource, bin = { oxlint: 'bin/oxlint' }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'randomuser-oxlint-'));
  const pkgDir = path.join(root, 'packages', 'app');
  const oxlintDir = path.join(root, 'node_modules', 'oxlint');
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.mkdirSync(path.join(oxlintDir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: 'fake-pkg', version: '1.0.0' }));
  fs.writeFileSync(path.join(oxlintDir, 'package.json'), JSON.stringify({ name: 'oxlint', version: '1.99.0', bin }));
  // Write without executable bits so execution must go through process.execPath.
  fs.writeFileSync(path.join(oxlintDir, 'bin', 'oxlint'), scriptSource, { mode: 0o644 });
  return { root, pkgDir };
}

describe('Heft oxlint run-script', function () {
  this.timeout(10000);

  /** @type {string[]} */
  const tempDirs = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('resolves hoisted oxlint from package.json and spawns it via process.execPath', async () => {
    const { runAsync } = await import(OXLINT_SCRIPT_URL);

    const fakeOxlint = `
      const fs = require('node:fs');
      const path = require('node:path');
      fs.writeFileSync(path.join(process.cwd(), 'ran.json'), JSON.stringify({ argv: process.argv.slice(2) }));
    `;

    const { root, pkgDir } = createHoistedWorkspace(fakeOxlint);
    tempDirs.push(root);
    const controller = new AbortController();
    /** @type {string[]} */
    const lines = [];

    await runAsync({
      heftTaskSession: {
        logger: { terminal: { writeLine: (line) => lines.push(line) } },
        parameters: { production: true }
      },
      heftConfiguration: { buildFolderPath: pkgDir },
      runOptions: { abortSignal: controller.signal }
    });

    lines.should.eql(['Using Oxlint version 1.99.0']);
    const ranPath = path.join(pkgDir, 'ran.json');
    should(fs.existsSync(ranPath)).equal(true);
    JSON.parse(fs.readFileSync(ranPath, 'utf8')).should.eql({ argv: [] });
  });

  it('fails with the oxlint exit code when the resolved CLI exits non-zero', async () => {
    const { runAsync } = await import(OXLINT_SCRIPT_URL);

    const { root, pkgDir } = createHoistedWorkspace('process.exit(2);\n', 'bin/oxlint');
    tempDirs.push(root);
    const controller = new AbortController();

    let err;
    try {
      await runAsync({
        heftTaskSession: {
          logger: { terminal: { writeLine() {} } },
          parameters: { production: true }
        },
        heftConfiguration: { buildFolderPath: pkgDir },
        runOptions: { abortSignal: controller.signal }
      });
    } catch (error) {
      err = error;
    }

    should.exist(err);
    /** @type {Error} */ (err).message.should.match(/oxlint failed with exit code 2/);
  });
});
