// @ts-check
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const should = require('should');

const TSC_SCRIPT_URL = pathToFileURL(path.resolve(__dirname, '../config/run-script/tsc.mjs')).href;

/**
 * Creates a minimal project directory with a fake `typescript/bin/tsc` script.
 * @param {string} scriptSource
 */
function createFakeWorkspace(scriptSource) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'randomuser-tsc-watch-'));
  const tsDir = path.join(dir, 'node_modules', 'typescript');
  fs.mkdirSync(path.join(tsDir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'fake-pkg', version: '1.0.0' }));
  fs.writeFileSync(path.join(tsDir, 'package.json'), JSON.stringify({ name: 'typescript', version: '7.1.2' }));
  fs.writeFileSync(path.join(tsDir, 'bin', 'tsc'), scriptSource);
  return dir;
}

/**
 * Waits until `predicate()` returns true or rejects after `timeoutMs`.
 * @param {() => boolean} predicate
 * @param {number} [timeoutMs]
 */
function waitFor(predicate, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const poll = () => {
      if (predicate()) {
        resolve(undefined);
        return;
      }
      if (Date.now() >= deadline) {
        reject(new Error('Timed out waiting for condition'));
        return;
      }
      setTimeout(poll, 10);
    };
    poll();
  });
}

describe('Heft tsc run-script (watch mode)', function () {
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

  it('keeps tsc --watch alive when a subsequent edit reports compile errors', async () => {
    const { runAsync } = await import(TSC_SCRIPT_URL);

    const fakeTsc = `
      const fs = require('node:fs');
      const path = require('node:path');
      const dir = process.cwd();
      const triggerError = path.join(dir, 'trigger-error');
      const triggerOk = path.join(dir, 'trigger-ok');
      const afterError = path.join(dir, 'after-error');
      const exited = path.join(dir, 'exited');
      let sentError = false;
      let sentOk = false;

      process.on('SIGTERM', () => {
        fs.writeFileSync(exited, 'SIGTERM');
        process.exit(0);
      });

      process.stdout.write('03:00:00 AM - Found 0 errors. Watching for file changes.\\n');

      const timer = setInterval(() => {
        if (!sentError && fs.existsSync(triggerError)) {
          sentError = true;
          process.stdout.write('03:00:01 AM - Found 1 error. Watching for file changes.\\n');
        }
        if (sentError && !sentOk && fs.existsSync(triggerOk)) {
          sentOk = true;
          process.stdout.write('03:00:02 AM - Found 0 errors. Watching for file changes.\\n');
          fs.writeFileSync(afterError, 'alive');
        }
      }, 10);
      timer.unref();
      setInterval(() => {}, 1000);
    `;

    const dir = createFakeWorkspace(fakeTsc);
    tempDirs.push(dir);
    const controller = new AbortController();

    let captured = '';
    const originalWrite = process.stdout.write.bind(process.stdout);
    /** @type {typeof process.stdout.write} */
    const interceptWrite = (chunk, ...rest) => {
      captured += String(chunk);
      const cb = rest.find((arg) => typeof arg === 'function');
      if (cb) {
        cb();
      }
      return true;
    };
    process.stdout.write = interceptWrite;

    try {
      await runAsync({
        heftTaskSession: {
          logger: { terminal: { writeLine() {} } },
          parameters: { watch: true }
        },
        heftConfiguration: { buildFolderPath: dir },
        runOptions: { abortSignal: controller.signal }
      });

      // Trigger a subsequent watch rebuild that reports a TypeScript error.
      fs.writeFileSync(path.join(dir, 'trigger-error'), '');
      await waitFor(() => captured.includes('Found 1 error.'));

      // Give the parent a moment to react, then trigger a follow-up clean rebuild.
      await new Promise((resolve) => setTimeout(resolve, 100));
      fs.writeFileSync(path.join(dir, 'trigger-ok'), '');

      await waitFor(() => fs.existsSync(path.join(dir, 'after-error')) || fs.existsSync(path.join(dir, 'exited')));

      should(fs.existsSync(path.join(dir, 'exited'))).equal(
        false,
        'tsc --watch was unexpectedly killed after a subsequent compile error'
      );
      should(fs.existsSync(path.join(dir, 'after-error'))).equal(true);
      captured.should.match(/03:00:02 AM - Found 0 errors\./);

      // Aborting the Heft run should still terminate the watch child cleanly.
      controller.abort();
      await waitFor(() => fs.existsSync(path.join(dir, 'exited')));
    } finally {
      process.stdout.write = originalWrite;
      controller.abort();
      // Wait briefly for child process teardown before removing temp dir.
      await waitFor(() => fs.existsSync(path.join(dir, 'exited'))).catch(() => {});
    }
  });

  it('still fails and stops tsc --watch when the initial compile has errors', async () => {
    const { runAsync } = await import(TSC_SCRIPT_URL);

    const fakeTsc = `
      const fs = require('node:fs');
      const path = require('node:path');
      const exited = path.join(process.cwd(), 'exited');
      process.on('SIGTERM', () => {
        fs.writeFileSync(exited, 'SIGTERM');
        process.exit(0);
      });
      process.stdout.write('03:00:00 AM - Found 2 errors. Watching for file changes.\\n');
      setInterval(() => {}, 1000);
    `;

    const dir = createFakeWorkspace(fakeTsc);
    tempDirs.push(dir);
    const controller = new AbortController();

    const originalWrite = process.stdout.write.bind(process.stdout);
    /** @type {typeof process.stdout.write} */
    const silentWrite = (_chunk, ...rest) => {
      const cb = rest.find((arg) => typeof arg === 'function');
      if (cb) {
        cb();
      }
      return true;
    };
    process.stdout.write = silentWrite;

    let err;
    try {
      await runAsync({
        heftTaskSession: {
          logger: { terminal: { writeLine() {} } },
          parameters: { watch: true }
        },
        heftConfiguration: { buildFolderPath: dir },
        runOptions: { abortSignal: controller.signal }
      });
    } catch (error) {
      err = error;
    } finally {
      process.stdout.write = originalWrite;
      controller.abort();
      await waitFor(() => fs.existsSync(path.join(dir, 'exited'))).catch(() => {});
    }

    should.exist(err);
    /** @type {Error} */ (err).message.should.match(/tsc failed with exit code 1/);
  });

  it('ignores "Found 0 errors." inside a diagnostic line and fails on the watch summary', async () => {
    const { runAsync } = await import(TSC_SCRIPT_URL);

    const fakeTsc = `
      const fs = require('node:fs');
      const path = require('node:path');
      const exited = path.join(process.cwd(), 'exited');
      process.on('SIGTERM', () => {
        fs.writeFileSync(exited, 'SIGTERM');
        process.exit(0);
      });
      process.stdout.write(
        'src/index.ts(1,1): error TS2322: Type \\'"Found 0 errors."\\' is not assignable to type \\'"ok"\\'.\\n'
      );
      process.stdout.write('03:00:00 AM - Found 1 error. Watching for file changes.\\n');
      setInterval(() => {}, 1000);
    `;

    const dir = createFakeWorkspace(fakeTsc);
    tempDirs.push(dir);
    const controller = new AbortController();

    const originalWrite = process.stdout.write.bind(process.stdout);
    /** @type {typeof process.stdout.write} */
    const silentWrite = (_chunk, ...rest) => {
      const cb = rest.find((arg) => typeof arg === 'function');
      if (cb) {
        cb();
      }
      return true;
    };
    process.stdout.write = silentWrite;

    let err;
    try {
      await runAsync({
        heftTaskSession: {
          logger: { terminal: { writeLine() {} } },
          parameters: { watch: true }
        },
        heftConfiguration: { buildFolderPath: dir },
        runOptions: { abortSignal: controller.signal }
      });
    } catch (error) {
      err = error;
    } finally {
      process.stdout.write = originalWrite;
      controller.abort();
      await waitFor(() => fs.existsSync(path.join(dir, 'exited'))).catch(() => {});
    }

    should.exist(err);
    /** @type {Error} */ (err).message.should.match(/tsc failed with exit code 1/);
  });
});
