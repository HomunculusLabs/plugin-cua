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
 * CUA_CANCEL action.
 *
 * Cancels a pending CUA computer-use run and optionally disconnects from the sandbox.
 */
export const cuaCancelAction: Action = {
  name: 'CUA_CANCEL',
  similes: ['CANCEL_CUA', 'STOP_CUA', 'ABORT_CUA', 'CANCEL_COMPUTER_USE'],
  description:
    'Cancels a pending CUA computer-use run. If a run is paused for safety approval, ' +
    'this action aborts it and optionally disconnects from the sandbox.',

  validate: async (
    runtime: IAgentRuntime,
    message: Memory,
    _state: State | undefined
  ): Promise<boolean> => {
    const service = runtime.getService('cua') as CuaComputerService | null;
    if (!service) return false;
    return service.hasPending(message.roomId as string);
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

    const roomId = message.roomId as string;

    try {
      await service.cancelLatest(roomId);

      const responseText = '🛑 CUA task cancelled.';
      if (callback) {
        await callback({ text: responseText, source: message.content.source });
      }

      return {
        success: true,
        text: responseText,
        data: { status: 'cancelled' },
      };
    } catch (err) {
      const errorMsg = `CUA cancel error: ${err instanceof Error ? err.message : String(err)}`;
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
        content: { text: 'cancel the CUA task' },
      },
      {
        name: '{{name2}}',
        content: {
          text: '🛑 CUA task cancelled.',
          actions: ['CUA_CANCEL'],
        },
      },
    ],
  ],
};
