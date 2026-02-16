import { Service, logger, type IAgentRuntime } from '@elizaos/core';
import { Computer, OSType } from '@trycua/computer';
import { type NormalizedCuaConfig, getPendingConfig } from '../config.ts';
import { OpenAIComputerUseRunner } from '../runners/openai/OpenAIComputerUseRunner.ts';
import { ElizaModelRunner } from '../runners/eliza/ElizaModelRunner.ts';
import type {
  ComputerUseRunner,
  PendingSafetyApproval,
  RunResult,
} from '../runners/types.ts';

/**
 * Map string OS type to the @trycua/computer OSType enum.
 */
function toOSType(osType: string): OSType {
  switch (osType) {
    case 'windows':
      return OSType.WINDOWS;
    case 'macos':
      return OSType.MACOS;
    case 'linux':
    default:
      return OSType.LINUX;
  }
}

/**
 * Lightweight local Computer wrapper that connects directly to a CUA
 * computer-server WebSocket endpoint (e.g. ws://localhost:8002/ws).
 *
 * This avoids the CloudComputer's API call to cua.ai to resolve the host,
 * which is unnecessary when running inside a Lume VM or any machine that
 * already has the cua-computer-server running locally.
 *
 * Implements just the subset of the Computer interface that the runner needs:
 * `interface.screenshot()`, `interface.getScreenSize()`, and action methods.
 */
import WebSocket from 'ws';

class LocalComputerInterface {
  private ws!: WebSocket;
  private wsUri: string;
  private commandLock: Promise<unknown> = Promise.resolve();

  constructor(host: string) {
    const protocol = 'ws';
    this.wsUri = host.includes(':')
      ? `${protocol}://${host}/ws`
      : `${protocol}://${host}:8000/ws`;
  }

  async waitForReady(timeout = 30): Promise<void> {
    const start = Date.now();
    while (Date.now() - start < timeout * 1000) {
      try {
        await this.connect();
        return;
      } catch {
        await new Promise(r => setTimeout(r, 1000));
      }
    }
    throw new Error(`Local CUA interface not ready after ${timeout}s`);
  }

  private connect(): Promise<void> {
    if (this.ws?.readyState === WebSocket.OPEN) return Promise.resolve();

    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUri);
      this.ws.on('open', () => resolve());
      this.ws.on('error', (err) => reject(err));
    });
  }

  private sendCommand(command: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const p = new Promise<Record<string, unknown>>((resolve, reject) => {
      const exec = async () => {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
          await this.connect();
        }
        return new Promise<Record<string, unknown>>((res, rej) => {
          const handler = (data: WebSocket.RawData) => {
            this.ws.off('message', handler);
            try {
              const resp = JSON.parse(data.toString());
              if (resp.error) rej(new Error(resp.error));
              else res(resp);
            } catch (e) { rej(e); }
          };
          this.ws.on('message', handler);
          this.ws.send(JSON.stringify({ command, params }));
        });
      };
      this.commandLock = this.commandLock.then(() => exec().then(resolve, reject));
    });
    return p;
  }

  async screenshot(): Promise<Buffer> {
    const resp = await this.sendCommand('screenshot');
    const b64 = (resp.image_data || resp.image || '') as string;
    return Buffer.from(b64, 'base64');
  }

  async getScreenSize(): Promise<{ width: number; height: number }> {
    const resp = await this.sendCommand('get_screen_size');
    const size = resp.size as { width: number; height: number } | undefined;
    return size ?? { width: 1920, height: 1080 };
  }

  async getCursorPosition(): Promise<{ x: number; y: number }> {
    const resp = await this.sendCommand('get_cursor_position');
    return (resp.position as { x: number; y: number }) ?? { x: 0, y: 0 };
  }

  // Mouse
  async leftClick(x?: number, y?: number) { await this.sendCommand('left_click', { x, y }); }
  async rightClick(x?: number, y?: number) { await this.sendCommand('right_click', { x, y }); }
  async doubleClick(x?: number, y?: number) { await this.sendCommand('double_click', { x, y }); }
  async moveCursor(x: number, y: number) { await this.sendCommand('move_cursor', { x, y }); }
  async mouseDown(x?: number, y?: number, button = 'left') { await this.sendCommand('mouse_down', { x, y, button }); }
  async mouseUp(x?: number, y?: number, button = 'left') { await this.sendCommand('mouse_up', { x, y, button }); }
  async drag(path: Array<[number, number]>, button = 'left', duration?: number) {
    await this.sendCommand('drag', { path, button, duration });
  }
  async dragTo(x: number, y: number, button = 'left', duration?: number) {
    await this.sendCommand('drag_to', { x, y, button, duration });
  }

  // Keyboard
  async typeText(text: string) { await this.sendCommand('type_text', { text }); }
  async pressKey(key: string) { await this.sendCommand('press_key', { key }); }
  async hotkey(...keys: string[]) { await this.sendCommand('hotkey', { keys }); }
  async keyDown(key: string) { await this.sendCommand('key_down', { key }); }
  async keyUp(key: string) { await this.sendCommand('key_up', { key }); }

  // Scroll
  async scroll(x: number, y: number) { await this.sendCommand('scroll', { x, y }); }
  async scrollDown(clicks = 3) { await this.sendCommand('scroll', { x: 0, y: -clicks }); }
  async scrollUp(clicks = 3) { await this.sendCommand('scroll', { x: 0, y: clicks }); }

  // Shell
  async runCommand(command: string): Promise<[string, string]> {
    const resp = await this.sendCommand('run_command', { command });
    return [(resp.stdout as string) ?? '', (resp.stderr as string) ?? ''];
  }

  // Misc
  async open(target: string) { await this.sendCommand('open', { target }); }

  disconnect() {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.close();
  }
}

class LocalComputer {
  private iface?: LocalComputerInterface;
  private _host: string;

  constructor(host: string) {
    this._host = host;
  }

  async run(): Promise<void> {
    this.iface = new LocalComputerInterface(this._host);
    await this.iface.waitForReady(30);
    logger.info(`CUA: local interface connected to ${this._host}`);
  }

  get interface(): LocalComputerInterface {
    if (!this.iface) throw new Error('LocalComputer not initialized. Call run() first.');
    return this.iface;
  }

  async disconnect(): Promise<void> {
    this.iface?.disconnect();
    this.iface = undefined;
  }
}

/**
 * CuaComputerService manages the CUA sandbox connection and computer-use runner.
 *
 * Responsibilities:
 * - Owns the Computer instance (lazy or eager connection)
 * - Creates and manages the ComputerUseRunner
 * - Serializes concurrent run requests with a lock
 * - Tracks pending safety approvals per room
 */
export class CuaComputerService extends Service {
  static override serviceType = 'cua';

  override capabilityDescription =
    'Provides computer-use automation via CUA cloud sandboxes. ' +
    'Can run UI tasks, take screenshots, and interact with desktop applications.';

  private computer?: Computer | LocalComputer;
  private runner?: ComputerUseRunner;
  private cfg!: NormalizedCuaConfig;

  /** Serialization lock — only one run at a time on one desktop. */
  private runLock: Promise<void> = Promise.resolve();

  /** Track the last run result per room for status queries. */
  private lastRunByRoom = new Map<string, { result: RunResult; timestamp: number }>();

  /** Whether we are currently connected. */
  private connected = false;

  constructor(runtime: IAgentRuntime) {
    super(runtime);
  }

  /**
   * Eliza service lifecycle: start.
   * Called AFTER plugin.init(), so pendingConfig should be available.
   */
  static override async start(runtime: IAgentRuntime): Promise<Service> {
    logger.info('CUA: starting CuaComputerService');
    const service = new CuaComputerService(runtime);

    // Pick up config from the module-level cache set during plugin.init()
    const cfg = getPendingConfig();
    if (cfg) {
      service.cfg = cfg;

      // Eagerly connect if configured
      if (cfg.connectOnStart) {
        logger.info('CUA: connecting to sandbox on start (CUA_CONNECT_ON_START=true)');
        try {
          await service.ensureConnected();
        } catch (err) {
          logger.warn(`CUA: eager connection failed (will retry lazily): ${err}`);
        }
      }
    } else {
      logger.warn('CUA: no config available at service start — configure() must be called before use');
    }

    return service;
  }

  /**
   * Manually set config (useful if init order differs or for testing).
   */
  configure(cfg: NormalizedCuaConfig): void {
    this.cfg = cfg;
  }

  /**
   * Eliza service lifecycle: stop.
   */
  static override async stop(runtime: IAgentRuntime): Promise<void> {
    logger.info('CUA: stopping CuaComputerService');
    const service = runtime.getService(CuaComputerService.serviceType);
    if (service && 'stop' in service && typeof service.stop === 'function') {
      await service.stop();
    }
  }

  override async stop(): Promise<void> {
    await this.disconnect();
    logger.info('CUA: CuaComputerService stopped');
  }

  // ── Connection Management ────────────────────────────────────

  /**
   * Ensure the CUA Computer is connected.
   *
   * In local mode (CUA_HOST set): connects directly to the WS endpoint.
   * In cloud mode: connects via the CUA cloud API + sandbox name.
   */
  async ensureConnected(): Promise<void> {
    if (this.connected && this.computer) return;

    if (!this.cfg) {
      throw new Error('CUA service not configured. Set CUA_HOST (local) or CUA_API_KEY + CUA_SANDBOX_NAME (cloud).');
    }

    if (this.cfg.host) {
      // ── Local mode ──────────────────────────────────────────────
      logger.info(`CUA: connecting to local host "${this.cfg.host}" (${this.cfg.osType})`);
      const local = new LocalComputer(this.cfg.host);
      await local.run();
      this.computer = local;
    } else {
      // ── Cloud mode ──────────────────────────────────────────────
      if (!this.cfg.cuaApiKey || !this.cfg.sandboxName) {
        throw new Error('Cloud mode requires CUA_API_KEY and CUA_SANDBOX_NAME.');
      }
      logger.info(`CUA: connecting to cloud sandbox "${this.cfg.sandboxName}" (${this.cfg.osType})`);
      this.computer = new Computer({
        apiKey: this.cfg.cuaApiKey,
        name: this.cfg.sandboxName,
        osType: toOSType(this.cfg.osType),
      });
      await this.computer.run();
    }

    this.connected = true;
    logger.info('CUA: connected');
  }

  /**
   * Disconnect from the sandbox.
   */
  async disconnect(): Promise<void> {
    if (this.computer) {
      try {
        await this.computer.disconnect();
      } catch (err) {
        logger.warn(`CUA: error during disconnect: ${err}`);
      }
      this.computer = undefined;
      this.connected = false;
      this.runner = undefined;
      logger.info('CUA: disconnected from sandbox');
    }
  }

  /**
   * Get or create the runner for the given room.
   *
   * Uses `ElizaModelRunner` (provider-agnostic, routes through runtime.useModel)
   * by default. Falls back to the OpenAI-specific `OpenAIComputerUseRunner` only
   * when `OPENAI_API_KEY` is set AND `CUA_COMPUTER_USE_MODEL` explicitly requests
   * the OpenAI Responses API computer-use tool (e.g. "computer-use-preview").
   */
  private getRunner(roomId: string): ComputerUseRunner {
    if (!this.runner) {
      if (!this.cfg) throw new Error('CUA service not configured');

      const useOpenAIRunner =
        this.cfg.openaiApiKey &&
        this.cfg.computerUseModel &&
        this.cfg.computerUseModel !== 'auto';

      if (useOpenAIRunner) {
        logger.info(`CUA: using OpenAI runner (model=${this.cfg.computerUseModel})`);
        this.runner = new OpenAIComputerUseRunner({
          computer: this.computer!,
          openaiApiKey: this.cfg.openaiApiKey!,
          model: this.cfg.computerUseModel,
          autoAckSafetyChecks: this.cfg.autoAckSafetyChecks,
          roomId,
        });
      } else {
        logger.info('CUA: using Eliza model runner (provider-agnostic via runtime.useModel)');
        this.runner = new ElizaModelRunner({
          runtime: this.runtime,
          computerInterface: this.computer!.interface as any,
          roomId,
        });
      }
    }
    return this.runner;
  }

  // ── Concurrency Lock ─────────────────────────────────────────

  private async withLock<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.runLock;
    let release!: () => void;
    this.runLock = new Promise<void>((r) => (release = r));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  // ── Public Task API ──────────────────────────────────────────

  /**
   * Run a computer-use task.
   */
  async runTask(roomId: string, goal: string): Promise<RunResult> {
    return this.withLock(async () => {
      await this.ensureConnected();
      const runner = this.getRunner(roomId);
      const result = await runner.run(goal, { maxSteps: this.cfg.maxSteps });

      this.lastRunByRoom.set(roomId, { result, timestamp: Date.now() });

      // Auto-disconnect after run if configured
      if (this.cfg.disconnectAfterRun && result.status !== 'paused_for_approval') {
        await this.disconnect();
      }

      return result;
    });
  }

  /**
   * Approve the most recent pending safety check for a room.
   */
  async approveLatest(roomId: string): Promise<RunResult> {
    return this.withLock(async () => {
      await this.ensureConnected();
      const runner = this.getRunner(roomId);
      const pending = runner.getPendingByRoom(roomId);
      if (!pending) {
        return {
          status: 'failed' as const,
          error: 'No pending safety approval for this room',
          steps: [],
        };
      }

      const result = await runner.approve(pending.runId);
      this.lastRunByRoom.set(roomId, { result, timestamp: Date.now() });

      if (this.cfg.disconnectAfterRun && result.status !== 'paused_for_approval') {
        await this.disconnect();
      }

      return result;
    });
  }

  /**
   * Cancel the latest pending run for a room.
   */
  async cancelLatest(roomId: string): Promise<void> {
    const runner = this.runner;
    if (!runner) return;

    const pending = runner.getPendingByRoom(roomId);
    if (pending) {
      await runner.cancel(pending.runId);
    }

    if (this.cfg?.disconnectAfterRun) {
      await this.disconnect();
    }
  }

  /**
   * Take a screenshot of the current sandbox state.
   * Returns base64-encoded PNG.
   */
  async screenshotBase64(): Promise<string> {
    await this.ensureConnected();
    const buf = await this.computer!.interface.screenshot();
    return buf.toString('base64');
  }

  /**
   * Check if a room has a pending safety approval.
   */
  hasPending(roomId: string): boolean {
    return this.runner?.hasPendingForRoom(roomId) ?? false;
  }

  /**
   * Get the pending approval for a room.
   */
  getPending(roomId: string): PendingSafetyApproval | undefined {
    return this.runner?.getPendingByRoom(roomId);
  }

  /**
   * Get current status info for the provider.
   */
  getStatus(): {
    connected: boolean;
    sandboxName: string;
    osType: string;
    lastRunByRoom: Record<string, { status: string; timestamp: number }>;
    pendingRooms: string[];
  } {
    const lastRuns: Record<string, { status: string; timestamp: number }> = {};
    for (const [room, entry] of this.lastRunByRoom) {
      lastRuns[room] = { status: entry.result.status, timestamp: entry.timestamp };
    }

    const pendingRooms: string[] = [];
    if (this.runner) {
      for (const room of this.lastRunByRoom.keys()) {
        if (this.runner.hasPendingForRoom(room)) {
          pendingRooms.push(room);
        }
      }
    }

    return {
      connected: this.connected,
      sandboxName: this.cfg?.sandboxName ?? '(not configured)',
      osType: this.cfg?.osType ?? '(not configured)',
      lastRunByRoom: lastRuns,
      pendingRooms,
    };
  }
}
