import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';

export function isAppUrl(target: string, origin: string): boolean {
  try { return new URL(target).origin === origin; } catch { return false; }
}

export function releasePage(version: string): string {
  return `https://github.com/SmartisanNaive/SpatialBridge/releases/tag/v${encodeURIComponent(version)}`;
}

export function parseBackendPort(line: string): number | undefined {
  const prefix = 'SPATIALBRIDGE_DESKTOP ';
  if (!line.startsWith(prefix)) return;
  const { port } = JSON.parse(line.slice(prefix.length)) as { port: unknown };
  if (!Number.isInteger(port) || (port as number) < 1 || (port as number) > 65535) {
    throw new Error('Invalid backend port');
  }
  return port as number;
}

export class Backend {
  private child?: ChildProcessWithoutNullStreams;
  private stopping = false;

  constructor(private readonly log: (message: string) => void) {}

  async start(command: string, args: string[], cwd: string, onExit: () => void): Promise<string> {
    const instance = randomUUID();
    const child = spawn(command, [...args, '--instance', instance], {
      cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONUNBUFFERED: '1', PYTHONNOUSERSITE: '1' },
    });
    this.child = child;
    child.stdin.on('error', () => {}); // Parent pipe may close during shutdown.
    child.stderr.on('data', (data: Buffer) => this.log(data.toString()));
    let ended = false;
    child.on('exit', (code, signal) => {
      ended = true;
      this.log(`Backend exited: ${code ?? signal}\n`);
      if (!this.stopping) onExit();
    });
    return new Promise((resolve, reject) => {
      let checking = false;
      const timer = setTimeout(() => finish(new Error('Backend startup timed out (120s)')), 120_000);
      const lines = createInterface({ input: child.stdout });
      const finish = (error?: Error, origin?: string) => {
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(origin!);
      };
      child.once('error', finish);
      child.once('exit', (code) => finish(new Error(`Backend stopped during startup (${code})`)));
      lines.on('line', (line) => {
        this.log(line + '\n');
        if (checking) return;
        let port: number | undefined;
        try { port = parseBackendPort(line); } catch (error) { finish(error as Error); return; }
        if (!port) return;
        checking = true;
        const origin = `http://127.0.0.1:${port}`;
        void (async () => {
          const deadline = Date.now() + 115_000;
          while (!ended && !this.stopping && Date.now() < deadline) {
            try {
              const response = await fetch(`${origin}/api/desktop/health`, { signal: AbortSignal.timeout(1000) });
              const body = await response.json() as { instance?: string };
              if (response.ok && body.instance === instance) { finish(undefined, origin); return; }
            } catch { /* Socket is reserved before Uvicorn starts accepting requests. */ }
            await new Promise((done) => setTimeout(done, 200));
          }
          finish(new Error('Backend did not become ready'));
        })();
      });
    });
  }

  async stop(): Promise<void> {
    this.stopping = true;
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 10_000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
      child.stdin.end('\n');
    });
  }
}
