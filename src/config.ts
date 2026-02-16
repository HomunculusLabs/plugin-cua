import { z } from 'zod';

/**
 * Zod schema for CUA plugin configuration.
 * Validates and normalizes environment variables.
 *
 * Supports two modes:
 *   - **Local mode**: Set `CUA_HOST` (e.g. "localhost:8002") to connect to a
 *     local CUA computer server (Lume VM). No `CUA_API_KEY` or sandbox name needed.
 *   - **Cloud mode**: Set `CUA_API_KEY` + `CUA_SANDBOX_NAME` to connect to a
 *     CUA cloud sandbox.
 */
export const cuaConfigSchema = z
  .object({
    CUA_HOST: z.string().min(1).optional(),
    CUA_API_KEY: z.string().min(1).optional(),
    CUA_SANDBOX_NAME: z.string().min(1).optional(),
    CUA_CONTAINER_NAME: z.string().min(1).optional(),
    CUA_OS_TYPE: z
      .enum(['linux', 'windows', 'macos', 'android'])
      .default('macos'),
    CUA_API_BASE: z.string().url().optional(),
    OPENAI_API_KEY: z.string().min(1).optional(),
    CUA_COMPUTER_USE_MODEL: z.string().default('auto'),
    CUA_MAX_STEPS: z.coerce.number().int().positive().default(30),
    CUA_AUTO_ACK_SAFETY_CHECKS: z
      .union([z.boolean(), z.string().transform((v) => v === 'true' || v === '1')])
      .default(false),
    CUA_CONNECT_ON_START: z
      .union([z.boolean(), z.string().transform((v) => v === 'true' || v === '1')])
      .default(false),
    CUA_DISCONNECT_AFTER_RUN: z
      .union([z.boolean(), z.string().transform((v) => v === 'true' || v === '1')])
      .default(true),
  })
  .refine(
    (data) => data.CUA_HOST || data.CUA_API_KEY,
    {
      message: 'Either CUA_HOST (local mode) or CUA_API_KEY (cloud mode) must be provided',
      path: ['CUA_HOST'],
    }
  )
  .refine(
    (data) => data.CUA_HOST || data.CUA_SANDBOX_NAME || data.CUA_CONTAINER_NAME,
    {
      message: 'Cloud mode requires CUA_SANDBOX_NAME or CUA_CONTAINER_NAME (or use CUA_HOST for local)',
      path: ['CUA_SANDBOX_NAME'],
    }
  );

/**
 * Normalized configuration for the CUA plugin.
 * Produced by parsing raw env/config through cuaConfigSchema.
 */
export interface NormalizedCuaConfig {
  /** Local mode: direct host:port (e.g. "localhost:8002"). When set, cloud fields are ignored. */
  host?: string;
  cuaApiKey?: string;
  sandboxName?: string;
  osType: 'linux' | 'windows' | 'macos' | 'android';
  apiBase?: string;
  openaiApiKey?: string;
  computerUseModel: string;
  maxSteps: number;
  autoAckSafetyChecks: boolean;
  connectOnStart: boolean;
  disconnectAfterRun: boolean;
}

/**
 * Parse and normalize raw config (from env / plugin config) into NormalizedCuaConfig.
 */
export function loadConfig(raw: Record<string, string | undefined>): NormalizedCuaConfig {
  const parsed = cuaConfigSchema.parse(raw);
  return {
    host: parsed.CUA_HOST,
    cuaApiKey: parsed.CUA_API_KEY,
    sandboxName: parsed.CUA_SANDBOX_NAME || parsed.CUA_CONTAINER_NAME,
    osType: parsed.CUA_OS_TYPE,
    apiBase: parsed.CUA_API_BASE,
    openaiApiKey: parsed.OPENAI_API_KEY,
    computerUseModel: parsed.CUA_COMPUTER_USE_MODEL,
    maxSteps: parsed.CUA_MAX_STEPS,
    autoAckSafetyChecks: Boolean(parsed.CUA_AUTO_ACK_SAFETY_CHECKS),
    connectOnStart: Boolean(parsed.CUA_CONNECT_ON_START),
    disconnectAfterRun: Boolean(parsed.CUA_DISCONNECT_AFTER_RUN),
  };
}

// ── Module-level config cache ──────────────────────────────────────
// Set during plugin.init(), consumed by CuaComputerService.start().
// Avoids circular imports by keeping it in config.ts rather than plugin.ts.

let pendingConfig: NormalizedCuaConfig | null = null;

/** Store config for the service to pick up later. */
export function setPendingConfig(cfg: NormalizedCuaConfig): void {
  pendingConfig = cfg;
}

/** Get the pending config (used by CuaComputerService.start). */
export function getPendingConfig(): NormalizedCuaConfig | null {
  return pendingConfig;
}
