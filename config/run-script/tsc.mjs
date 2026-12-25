import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

/**
 * Heft task that typechecks and emits with the TypeScript 7.1 `tsc` binary.
 *
 * @rushstack/heft-typescript-plugin drives compilation through the classic
 * `typescript` JavaScript API (`createProgram`, `readConfigFile`). TypeScript
 * 7.1 does not ship that API — `require('typescript')` only exports `version`,
 * and the new API is `typescript/sync`, which the plugin does not call. The
 * plugin's newest tested compiler is 5.8. This task shells out to `tsc` instead,
 * which is the supported way to build with TypeScript 7.
 *
 * Watch mode (`heft build-watch`) keeps a `tsc --watch` process running after
 * the first compile so later edits still rebuild. The promise resolves once
 * that first compile finishes, which lets the rest of the Heft graph run.
 *
 * @param {import('@rushstack/heft').IRunScriptOptions} options
 */
export async function runAsync(options) {
  const { heftTaskSession, heftConfiguration, runOptions } = options;
  const { buildFolderPath } = heftConfiguration;
  const require = createRequire(path.join(buildFolderPath, 'package.json'));
  const { version } = require('typescript/package.json');
  const terminal = heftTaskSession.logger.terminal;

  terminal.writeLine(`Using TypeScript version ${version}`);

  const tscPath = path.join(path.dirname(require.resolve('typescript/package.json')), 'bin', 'tsc');
  const watch = heftTaskSession.parameters.watch;
  const args = [tscPath, '--pretty', 'false'];
  if (watch) {
    args.push('--watch', '--preserveWatchOutput');
  }

  const exitCode = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: buildFolderPath,
      stdio: watch ? ['ignore', 'pipe', 'pipe'] : 'inherit'
    });

    const onAbort = () => {
      child.kill('SIGTERM');
    };

    if (runOptions.abortSignal.aborted) {
      onAbort();
    } else {
      runOptions.abortSignal.addEventListener('abort', onAbort, { once: true });
    }

    let settled = false;
    const finish = (code, keepChild) => {
      if (settled) {
        return;
      }
      settled = true;
      if (!keepChild) {
        runOptions.abortSignal.removeEventListener('abort', onAbort);
      }
      resolve(code);
    };

    if (watch) {
      let buffer = '';
      const onData = (chunk) => {
        const text = chunk.toString();
        process.stdout.write(text);
        if (settled) {
          return;
        }
        buffer += text;
        const match = buffer.match(/(?:^|\r?\n)[^\r\n]*Found (\d+) errors?\. Watching for file changes\.\r?\n/);
        if (match) {
          const errors = Number(match[1]);
          buffer = '';
          if (errors > 0) {
            child.kill('SIGTERM');
            finish(1, false);
            return;
          }
          // Leave `tsc --watch` running for later edits. Abort still kills it.
          finish(0, true);
        }
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', (chunk) => {
        process.stderr.write(chunk);
      });
    }

    child.on('error', (error) => {
      runOptions.abortSignal.removeEventListener('abort', onAbort);
      reject(error);
    });
    child.on('close', (code, signal) => {
      runOptions.abortSignal.removeEventListener('abort', onAbort);
      if (signal && !settled) {
        reject(new Error(`tsc aborted by signal ${signal}`));
        return;
      }
      finish(code ?? 1, false);
    });
  });

  if (exitCode !== 0) {
    throw new Error(`tsc failed with exit code ${exitCode}`);
  }
}
