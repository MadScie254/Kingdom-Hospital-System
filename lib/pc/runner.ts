import { spawn } from "node:child_process";

export type RunOptions = {
  /** A non-zero exit code is an answer, not an error. */
  allowFail?: boolean;
  cwd?: string;
  /** Added to this process's environment for the one command. Secrets go here, never on the command line. */
  env?: Record<string, string>;
};
export type RunResult = { code: number; stdout: string; stderr: string };

/** Everything the installer asks the computer to do goes through this, so a test can record the calls instead of running them. */
export type Runner = {
  /** Resolves with the result; rejects with RunError when the command cannot start or exits with a non-zero code (unless allowFail). */
  run(cmd: string, args: string[], opts?: RunOptions): Promise<RunResult>;
};

export class RunError extends Error {
  constructor(
    message: string,
    readonly code: number | null,
    readonly stdout: string,
    readonly stderr: string,
  ) {
    super(message);
    this.name = "RunError";
  }
}

const MAX_OUTPUT = 1_000_000;

/** The first line that says something, cut to fit a message. */
const gist = (text: string): string => (text.split(/\r?\n/).find((l) => l.trim()) ?? "").trim().slice(0, 300);

/**
 * Runs a real command: no shell, and the arguments are passed one by one, so `obj=` and `actions=` stay separate words and a path with spaces
 * stays one word.
 */
export function realRunner(): Runner {
  return {
    run(cmd, args, opts = {}) {
      return new Promise((resolve, reject) => {
        const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env ? { ...process.env, ...opts.env } : process.env, windowsHide: true, shell: false });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (c: Buffer) => {
          if (stdout.length < MAX_OUTPUT) stdout += c.toString();
        });
        child.stderr.on("data", (c: Buffer) => {
          if (stderr.length < MAX_OUTPUT) stderr += c.toString();
        });
        child.on("error", (e) => reject(new RunError(`${cmd} could not be started: ${e.message}`, null, stdout, stderr)));
        child.on("close", (code) => {
          const result = { code: code ?? -1, stdout, stderr };
          if (result.code === 0 || opts.allowFail) resolve(result);
          else reject(new RunError(`${cmd} ${args[0] ?? ""} stopped with code ${result.code}: ${gist(stderr) || gist(stdout)}`.replace(/\s+/g, " "), result.code, stdout, stderr));
        });
      });
    },
  };
}
