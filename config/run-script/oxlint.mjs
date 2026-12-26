import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

/**
 * Heft task that runs Oxlint before ESLint.
 *
 * Type-aware linting is enabled in .oxlintrc.json (`options.typeAware`).
 * `heft build --fix` forwards `--fix` here. Production builds never autofix,
 * matching @rushstack/heft-lint-plugin. The lint plugin owns the `--fix`
 * parameter, so this script reads argv instead of the task parameter scope.
 *
 * @param {import('@rushstack/heft').IRunScriptOptions} options
 */
export async function runAsync(options) {
  const { heftTaskSession, heftConfiguration, runOptions } = options;
  const { buildFolderPath } = heftConfiguration;
  const require = createRequire(path.join(buildFolderPath, 'package.json'));
  const oxlintPkgPath = require.resolve('oxlint/package.json');
  const { version, bin } = require(oxlintPkgPath);
  const terminal = heftTaskSession.logger.terminal;

  terminal.writeLine(`Using Oxlint version ${version}`);

  const fix = !heftTaskSession.parameters.production && process.argv.includes('--fix');
  const binRelPath = typeof bin === 'string' ? bin : (bin?.oxlint ?? path.join('bin', 'oxlint'));
  const oxlintPath = path.join(path.dirname(oxlintPkgPath), binRelPath);
  const args = fix ? [oxlintPath, '--fix'] : [oxlintPath];

  const exitCode = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: buildFolderPath,
      stdio: 'inherit'
    });

    const onAbort = () => {
      child.kill('SIGTERM');
    };

    if (runOptions.abortSignal.aborted) {
      onAbort();
    } else {
      runOptions.abortSignal.addEventListener('abort', onAbort, { once: true });
    }

    child.on('error', (error) => {
      runOptions.abortSignal.removeEventListener('abort', onAbort);
      reject(error);
    });
    child.on('close', (code, signal) => {
      runOptions.abortSignal.removeEventListener('abort', onAbort);
      if (signal) {
        reject(new Error(`oxlint aborted by signal ${signal}`));
        return;
      }
      resolve(code ?? 1);
    });
  });

  if (exitCode !== 0) {
    throw new Error(`oxlint failed with exit code ${exitCode}`);
  }
}
