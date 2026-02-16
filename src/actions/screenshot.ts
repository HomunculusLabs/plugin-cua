import {
  type Action,
  type ActionResult,
  type HandlerCallback,
  type IAgentRuntime,
  type Memory,
  type State,
  logger,
} from '@elizaos/core';
import { CuaComputerService } from '../services/CuaComputerService.ts';

/**
 * CUA_SCREENSHOT action.
 *
 * Takes a screenshot of the current CUA sandbox desktop and returns it as base64.
 * Useful for debugging and UX.
 */
export const cuaScreenshotAction: Action = {
  name: 'CUA_SCREENSHOT',
  similes: ['TAKE_SCREENSHOT', 'SANDBOX_SCREENSHOT', 'DESKTOP_SCREENSHOT'],
  description:
    'Takes a screenshot of the current CUA sandbox desktop. ' +
    'Returns the screenshot as a base64-encoded image for inspection.',

  validate: async (
    _runtime: IAgentRuntime,
    _message: Memory,
    _state: State | undefined
  ): Promise<boolean> => {
    return Boolean(
      process.env.CUA_API_KEY &&
        (process.env.CUA_SANDBOX_NAME || process.env.CUA_CONTAINER_NAME)
    );
  },

  handler: async (
    runtime: IAgentRuntime,
    message: Memory,
    _state: State | undefined,
    _options: Record<string, unknown> = {},
    callback?: HandlerCallback
  ): Promise<ActionResult> => {
    const service = runtime.getService('cua') as CuaComputerService | null;
    if (!service) {
      const errorMsg = 'CUA service not available.';
      if (callback) {
        await callback({ text: errorMsg, source: message.content.source });
      }
      return { success: false, error: errorMsg };
    }

    try {
      const screenshotBase64 = await service.screenshotBase64();

      const responseText = '📸 Screenshot captured from the CUA sandbox.';
      if (callback) {
        await callback({
          text: responseText,
          source: message.content.source,
        });
      }

      return {
        success: true,
        text: responseText,
        data: {
          screenshotBase64,
          mimeType: 'image/png',
          timestamp: Date.now(),
        },
      };
    } catch (err) {
      const errorMsg = `CUA screenshot error: ${err instanceof Error ? err.message : String(err)}`;
      logger.error(errorMsg);
      if (callback) {
        await callback({ text: errorMsg, source: message.content.source });
      }
      return { success: false, error: errorMsg };
    }
  },

  examples: [
    [
      {
        name: '{{name1}}',
        content: { text: 'take a screenshot of the sandbox' },
      },
      {
        name: '{{name2}}',
        content: {
          text: '📸 Screenshot captured from the CUA sandbox.',
          actions: ['CUA_SCREENSHOT'],
        },
      },
    ],
  ],
};
