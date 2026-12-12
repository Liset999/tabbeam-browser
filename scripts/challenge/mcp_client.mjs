// Lightweight stdio JSON-RPC 2.0 MCP client with per-call latency/byte tracking.
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';

export class StdioMcpClient {
  constructor(command, args = [], { env = process.env, timeoutMs = 20000 } = {}) {
    this.command = command;
    this.args = args;
    this.env = env;
    this.defaultTimeoutMs = timeoutMs;
    this.proc = null;
    this.nextId = 1;
    this.pending = new Map();
    this.buf = '';
    this.stderr = '';
    this.calls = [];
    this.totalBytes = 0;
    this.totalCallMs = 0;
  }

  async start() {
    this.proc = spawn(this.command, this.args, {
      env: this.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc.stdout.on('data', (chunk) => {
      this.buf += chunk.toString('utf8');
      let nl;
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id != null && this.pending.has(msg.id)) {
          const p = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          clearTimeout(p.timer);
          const raw = line;
          if (msg.error) {
            p.resolve({ ok: false, error: msg.error.message || JSON.stringify(msg.error), raw, result: null });
          } else {
            p.resolve({ ok: true, error: null, raw, result: msg.result });
          }
        }
      }
    });
    this.proc.stderr.on('data', (d) => {
      this.stderr += d.toString('utf8');
      if (this.stderr.length > 8000) this.stderr = this.stderr.slice(-8000);
    });
    this.proc.on('exit', (code) => {
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.resolve({ ok: false, error: `MCP server exited with code ${code}`, raw: '', result: null });
      }
      this.pending.clear();
    });

    const init = await this.rpc('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'tabbeam-challenge-runner', version: '1.0' },
    }, 30000);
    if (!init.ok) throw new Error(`MCP initialize failed: ${init.error}\n${this.stderr}`);
    this.notify('notifications/initialized');
    return init.result;
  }

  notify(method, params) {
    if (!this.proc?.stdin?.writable) return;
    const msg = params === undefined
      ? { jsonrpc: '2.0', method }
      : { jsonrpc: '2.0', method, params };
    this.proc.stdin.write(JSON.stringify(msg) + '\n');
  }

  rpc(method, params = {}, timeoutMs = this.defaultTimeoutMs) {
    return new Promise((resolve) => {
      if (!this.proc?.stdin?.writable) {
        return resolve({ ok: false, error: 'MCP stdin not writable', raw: '', result: null });
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          resolve({ ok: false, error: `MCP timeout after ${timeoutMs}ms (${method})`, raw: '', result: null });
        }
      }, timeoutMs);
      this.pending.set(id, { resolve, timer });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  async listTools() {
    const r = await this.rpc('tools/list', {});
    return r.ok ? (r.result?.tools || []) : [];
  }

  resetMetrics() {
    this.calls = [];
    this.totalBytes = 0;
    this.totalCallMs = 0;
  }

  async callTool(name, args = {}, { timeoutMs = this.defaultTimeoutMs, record = true } = {}) {
    const t0 = performance.now();
    const r = await this.rpc('tools/call', { name, arguments: args }, timeoutMs);
    const ms = performance.now() - t0;
    const textParts = Array.isArray(r.result?.content)
      ? r.result.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n')
      : '';
    const isErr = !r.ok || Boolean(r.result?.isError);
    const errText = isErr ? (r.error || textParts || 'MCP tool error').slice(0, 300) : null;
    const bytes = Buffer.byteLength(r.raw || textParts || '', 'utf8');
    if (record) {
      this.calls.push({ action: name, ok: !isErr, ms: +ms.toFixed(1), bytes, error: errText });
      this.totalBytes += bytes;
      this.totalCallMs += ms;
    }
    return {
      ok: !isErr,
      ms: +ms.toFixed(1),
      bytes,
      text: textParts,
      result: r.result,
      error: errText,
    };
  }

  summary() {
    return {
      call_count: this.calls.length,
      tool_ms: +this.totalCallMs.toFixed(1),
      response_bytes: this.totalBytes,
      est_tokens: Math.round(this.totalBytes / 4),
      failed_calls: this.calls.filter((c) => !c.ok).map((c) => ({ action: c.action, error: c.error })),
    };
  }

  async close() {
    if (!this.proc) return;
    try {
      this.proc.stdin.end();
    } catch {}
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        try { this.proc.kill('SIGKILL'); } catch {}
        resolve();
      }, 2000);
      this.proc.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
      try { this.proc.kill('SIGTERM'); } catch {}
    });
    this.proc = null;
  }
}
