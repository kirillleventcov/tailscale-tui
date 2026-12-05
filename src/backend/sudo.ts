// Privileged tailscale commands run as the user first and go through sudo once Tailscale says it
// needs root. sudo asks for the password on the terminal, so the asking is the app's job.
import type { CliResult } from "./cli";

/** never: run as the user. auto: switch to sudo when a command needs root. always: sudo from the start. */
export type SudoMode = "never" | "auto" | "always";

/**
 * Lets sudo ask for the password. Resolves true once sudo accepted it, false when the user gave up
 * or nobody is there to ask (a background refresh).
 */
export type SudoPrompt = () => Promise<boolean>;

/** Starts a process and collects its output. */
export type Exec = (argv: string[], timeoutMs: number) => Promise<CliResult>;

/** sudo forgets the password after a few idle minutes (timestamp_timeout); refresh well before. */
const KEEP_ALIVE_MS = 60_000;

/** tailscaled refused a caller that is neither root nor the operator, or the CLI itself wants root. */
export function needsRoot(res: CliResult): boolean {
  if (res.code === 0 || res.timedOut) return false;
  const out = `${res.stderr}\n${res.stdout}`.toLowerCase();
  // Taildrive is refused by the tailnet policy; root does not help.
  if (/taildrive sharing not enabled|drive:share/.test(out)) return false;
  return out.includes("access denied") || out.includes("must be root");
}

/** sudo itself failed (no password cached, not in sudoers...); the command never ran. */
function sudoFailed(res: CliResult): boolean {
  return res.code !== 0 && /^sudo(-rs)?: /m.test(res.stderr);
}

/** `sudo -n` has no cached credentials and would have asked for a password. */
export function sudoWantsPassword(res: CliResult): boolean {
  return (
    sudoFailed(res) &&
    /^sudo(-rs)?: .*(password|authentication) is required/im.test(res.stderr)
  );
}

export class Sudo {
  private on: boolean;
  private prompt: SudoPrompt | null = null;
  private asking: Promise<boolean> | null = null;
  private keepAlive: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly mode: SudoMode,
    private readonly exec: Exec,
    private readonly keepAliveMs = KEEP_ALIVE_MS,
  ) {
    this.on = mode === "always";
  }

  /** Privileged commands currently go through sudo. */
  get active(): boolean {
    return this.on;
  }

  setPrompt(prompt: SudoPrompt): void {
    this.prompt = prompt;
  }

  /** Run `argv`, which may need root: as the user first in auto mode, else through `sudo -n`. */
  async run(argv: string[], timeoutMs: number): Promise<CliResult> {
    let refused: CliResult | null = null;
    if (!this.on) {
      const res = await this.exec(argv, timeoutMs);
      if (this.mode !== "auto" || !needsRoot(res)) return res;
      refused = res;
    }
    const sudo = ["sudo", "-n", ...argv];
    let res = await this.exec(sudo, timeoutMs);
    if (sudoWantsPassword(res)) {
      // Declined: Tailscale's own refusal explains more than sudo's.
      if (!(await this.ask())) return refused ?? res;
      res = await this.exec(sudo, timeoutMs);
    }
    if (!sudoFailed(res)) this.start();
    return res;
  }

  /** One prompt at a time; commands waiting on it share the answer. */
  private ask(): Promise<boolean> {
    if (!this.prompt) return Promise.resolve(false);
    this.asking ??= this.prompt().finally(() => {
      this.asking = null;
    });
    return this.asking;
  }

  /** Use sudo from now on and keep its credentials fresh, so the password is asked for once. */
  private start(): void {
    this.on = true;
    if (this.keepAlive || this.keepAliveMs <= 0) return;
    this.keepAlive = setInterval(() => {
      this.exec(["sudo", "-n", "-v"], 5000).catch(() => {});
    }, this.keepAliveMs);
    this.keepAlive.unref?.();
  }
}
