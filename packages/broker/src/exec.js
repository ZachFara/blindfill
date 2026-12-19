// Runs an agent's command for run_with_secret: /bin/sh -c, closed stdin, 2-minute limit, up to 4 MB of output. The
// broker scrubs the whole output before shortening it, so a cut never splits the secret.

import { execFile } from 'node:child_process';


export function runCommand({ command, cwd, env }) {
  return new Promise((resolve) => {
    const child = execFile('/bin/sh', ['-c', command], { cwd, env, timeout: 120_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({
        code: err ? (typeof err.code === 'number' ? err.code : -1) : 0,
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? ''),
        timedOut: Boolean(err?.killed),
      });
    });
    child.stdin.end();
  });
}
