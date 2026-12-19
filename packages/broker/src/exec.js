// Runs an agent's command for run_with_secret: /bin/sh -c, closed stdin, 2-minute limit, last 64 KB of each stream.

import { execFile } from 'node:child_process';

const KEEP = 64 * 1024;

export function runCommand({ command, cwd, env }) {
  return new Promise((resolve) => {
    const child = execFile('/bin/sh', ['-c', command], { cwd, env, timeout: 120_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({
        code: err ? (typeof err.code === 'number' ? err.code : -1) : 0,
        stdout: String(stdout ?? '').slice(-KEEP),
        stderr: String(stderr ?? '').slice(-KEEP),
        timedOut: Boolean(err?.killed),
      });
    });
    child.stdin.end();
  });
}
