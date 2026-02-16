import type { Plugin } from '@elizaos/core';
import { logger } from '@elizaos/core';
import { z } from 'zod';
import { loadConfig, setPendingConfig } from './config.ts';
import { CuaComputerService } from './services/CuaComputerService.ts';
import { cuaRunTaskAction } from './actions/runTask.ts';
import { cuaApproveAction } from './actions/approve.ts';
import { cuaCancelAction } from './actions/cancel.ts';
import { cuaScreenshotAction } from './actions/screenshot.ts';
import { cuaStatusProvider } from './providers/status.ts';
import { cuaRoutes } from './routes.ts';

/**
 * CUA (Computer Use Agent) Plugin for ElizaOS.
 *
 * Provides computer-use automation via CUA cloud sandboxes.
 * An agent can run UI tasks, take screenshots, and interact with desktop
 * applications inside a virtual machine using a vision-language model.
 *
 * Architecture:
 * - CuaComputerService: Manages sandbox connection + runner
 * - CUA_RUN_TASK action: Runs the full observe→reason→act loop
 * - CUA_APPROVE / CUA_CANCEL: Safety check management
 * - CUA_SCREENSHOT: Debug / UX utility
 * - CUA_STATUS provider: Exposes connection state to agent prompts
 * - REST routes: Enables external automation and future UI
 */
export const cuaPlugin: Plugin = {
  name: 'cua',
  description:
    'CUA (Computer Use Agent) plugin — run computer-use tasks in cloud sandboxes ' +
    'using vision-language models. Supports automated desktop interactions, ' +
    'safety check pausing, and screenshot capture.',

  config: {
    CUA_HOST: process.env.CUA_HOST,
    CUA_API_KEY: process.env.CUA_API_KEY,
    CUA_SANDBOX_NAME: process.env.CUA_SANDBOX_NAME,
    CUA_CONTAINER_NAME: process.env.CUA_CONTAINER_NAME,
    CUA_OS_TYPE: process.env.CUA_OS_TYPE,
    CUA_API_BASE: process.env.CUA_API_BASE,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    CUA_COMPUTER_USE_MODEL: process.env.CUA_COMPUTER_USE_MODEL,
    CUA_MAX_STEPS: process.env.CUA_MAX_STEPS,
    CUA_AUTO_ACK_SAFETY_CHECKS: process.env.CUA_AUTO_ACK_SAFETY_CHECKS,
    CUA_CONNECT_ON_START: process.env.CUA_CONNECT_ON_START,
    CUA_DISCONNECT_AFTER_RUN: process.env.CUA_DISCONNECT_AFTER_RUN,
  },

  async init(config: Record<string, string>) {
    logger.info('CUA: initializing plugin');

    try {
      // Validate and normalize configuration
      const normalizedConfig = loadConfig(config);

      // Store config for the service to pick up during start()
      // (services are registered after init() in Eliza's lifecycle)
      setPendingConfig(normalizedConfig);

      // Set env vars so action validate() and other components can read them
      for (const [key, value] of Object.entries(config)) {
        if (value) process.env[key] = value;
      }

      const modeDesc = normalizedConfig.host
        ? `local host=${normalizedConfig.host}`
        : `cloud sandbox=${normalizedConfig.sandboxName}`;
      logger.info(
        `CUA: plugin initialized (${modeDesc}, ` +
          `os=${normalizedConfig.osType}, model=${normalizedConfig.computerUseModel})`
      );
    } catch (error) {
      if (error instanceof z.ZodError) {
        const errorMessages =
          error.issues?.map((e) => e.message)?.join(', ') || 'Unknown validation error';
        throw new Error(`CUA plugin configuration error: ${errorMessages}`);
      }
      throw new Error(
        `CUA plugin initialization failed: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  },

  services: [CuaComputerService],

  actions: [cuaRunTaskAction, cuaApproveAction, cuaCancelAction, cuaScreenshotAction],

  providers: [cuaStatusProvider],

  routes: cuaRoutes,
};

export default cuaPlugin;
