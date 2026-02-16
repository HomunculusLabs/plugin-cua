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
 * CUA_APPROVE action.
 *
 * Approves the most recent pending safety check for the current room
 * and continues the paused computer-use run.
 */
export const cuaApproveAction: Action = {
  name: 'CUA_APPROVE',
  similes: ['APPROVE_SAFETY_CHECK', 'APPROVE_CUA', 'CONTINUE_CUA', 'ACK_SAFETY'],
  description:
    'Approves a pending CUA safety check and continues the paused computer-use run. ' +
    'Only valid when a run is paused for safety approval in the current room.',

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

    if (!service.hasPending(roomId)) {
      const errorMsg = 'No pending CUA safety approval in this room.';
      if (callback) {
        await callback({ text: errorMsg, source: message.content.source });
      }
      return { success: false, error: errorMsg };
    }

    if (callback) {
      await callback({
        text: '✅ Approving safety check and continuing CUA task…',
        source: message.content.source,
      });
    }

    try {
      const result = await service.approveLatest(roomId);

      switch (result.status) {
        case 'completed': {
          const responseText =
            `✅ CUA task completed after approval (${result.steps.length} total steps).\n\n` +
            result.finalText;

          if (callback) {
            await callback({ text: responseText, source: message.content.source });
          }
          return {
            success: true,
            text: responseText,
            data: {
              status: 'completed',
              stepsCount: result.steps.length,
              finalText: result.finalText,
            },
          };
        }

        case 'paused_for_approval': {
          const checks = result.pending.pendingSafetyChecks as Array<{ message?: string }>;
          const checkDescriptions = checks
            .map((c, i) => `  ${i + 1}. ${c.message || 'Safety check required'}`)
            .join('\n');

          const responseText =
            `⚠️ Another safety approval required.\n\n` +
            `**Pending safety checks:**\n${checkDescriptions}\n\n` +
            `Reply with "approve" to continue or "cancel" to abort.`;

          if (callback) {
            await callback({ text: responseText, source: message.content.source });
          }
          return {
            success: true,
            text: responseText,
            data: {
              status: 'paused_for_approval',
              runId: result.pending.runId,
            },
          };
        }

        case 'failed': {
          const responseText = `❌ CUA task failed after approval: ${result.error}`;
          if (callback) {
            await callback({ text: responseText, source: message.content.source });
          }
          return {
            success: false,
            error: result.error,
            text: responseText,
          };
        }
      }
    } catch (err) {
      const errorMsg = `CUA approve error: ${err instanceof Error ? err.message : String(err)}`;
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
        content: { text: 'approve' },
      },
      {
        name: '{{name2}}',
        content: {
          text: '✅ Approving safety check and continuing CUA task…',
          actions: ['CUA_APPROVE'],
        },
      },
    ],
  ],
};
