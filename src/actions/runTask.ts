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
 * CUA_RUN_TASK action.
 *
 * Runs a computer-use task inside a CUA sandbox using a vision-language model.
 * The task is described as a natural-language goal extracted from the user's message.
 * The action runs the full observe→reason→act loop and returns the result.
 */
export const cuaRunTaskAction: Action = {
  name: 'CUA_RUN_TASK',
  similes: [
    'COMPUTER_USE',
    'RUN_IN_SANDBOX',
    'BROWSER_AUTOMATION',
    'DESKTOP_AUTOMATION',
    'USE_COMPUTER',
    'SANDBOX_TASK',
  ],
  description:
    'Runs a computer-use task in a CUA cloud sandbox. The agent controls a virtual desktop ' +
    'using a vision-language model to observe the screen and execute actions (click, type, scroll, etc.) ' +
    'to accomplish the given goal. Returns the final result or pauses for safety approval.',

  validate: async (
    _runtime: IAgentRuntime,
    _message: Memory,
    _state: State | undefined
  ): Promise<boolean> => {
    // Local mode: CUA_HOST is sufficient (uses Eliza's configured model provider)
    // Cloud mode: CUA_API_KEY + sandbox name
    // OPENAI_API_KEY only required when using the OpenAI-specific computer-use-preview model
    const hasLocal = Boolean(process.env.CUA_HOST);
    const hasCloud = Boolean(
      process.env.CUA_API_KEY &&
        (process.env.CUA_SANDBOX_NAME || process.env.CUA_CONTAINER_NAME)
    );
    return hasLocal || hasCloud;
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
      const errorMsg = 'CUA service not available. Is the plugin configured correctly?';
      logger.error(errorMsg);
      if (callback) {
        await callback({ text: errorMsg, source: message.content.source });
      }
      return { success: false, error: errorMsg };
    }

    // Extract the goal from the message
    const goal = extractGoal(message);
    if (!goal) {
      const errorMsg = 'Could not determine a computer-use goal from the message.';
      if (callback) {
        await callback({ text: errorMsg, source: message.content.source });
      }
      return { success: false, error: errorMsg };
    }

    // Notify user we're starting
    if (callback) {
      await callback({
        text: `🖥️ Starting CUA task: "${goal.substring(0, 100)}${goal.length > 100 ? '…' : ''}"`,
        source: message.content.source,
      });
    }

    try {
      const result = await service.runTask(message.roomId as string, goal);

      switch (result.status) {
        case 'completed': {
          const responseText =
            `✅ CUA task completed (${result.steps.length} steps).\n\n` +
            result.finalText;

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
              status: 'completed',
              stepsCount: result.steps.length,
              finalText: result.finalText,
              hasScreenshot: Boolean(result.finalScreenshotBase64),
            },
          };
        }

        case 'paused_for_approval': {
          const checks = result.pending.pendingSafetyChecks as Array<{ message?: string }>;
          const checkDescriptions = checks
            .map((c, i) => `  ${i + 1}. ${c.message || 'Safety check required'}`)
            .join('\n');

          const responseText =
            `⚠️ CUA task paused — safety approval required.\n\n` +
            `**Pending safety checks:**\n${checkDescriptions}\n\n` +
            `Reply with "approve" to continue or "cancel" to abort.`;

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
              status: 'paused_for_approval',
              runId: result.pending.runId,
              safetyChecks: result.pending.pendingSafetyChecks,
              stepsCompleted: result.pending.stepsSoFar.length,
            },
          };
        }

        case 'failed': {
          const responseText =
            `❌ CUA task failed after ${result.steps.length} steps: ${result.error}`;

          if (callback) {
            await callback({
              text: responseText,
              source: message.content.source,
            });
          }

          return {
            success: false,
            error: result.error,
            text: responseText,
            data: {
              status: 'failed',
              stepsCount: result.steps.length,
            },
          };
        }
      }
    } catch (err) {
      const errorMsg = `CUA task error: ${err instanceof Error ? err.message : String(err)}`;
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
        content: {
          text: 'Open Firefox and go to google.com',
        },
      },
      {
        name: '{{name2}}',
        content: {
          text: '🖥️ Starting CUA task: "Open Firefox and go to google.com"',
          actions: ['CUA_RUN_TASK'],
        },
      },
    ],
    [
      {
        name: '{{name1}}',
        content: {
          text: 'Take a screenshot of the desktop and tell me what you see',
        },
      },
      {
        name: '{{name2}}',
        content: {
          text: '🖥️ Starting CUA task: "Take a screenshot of the desktop and tell me what you see"',
          actions: ['CUA_RUN_TASK'],
        },
      },
    ],
    [
      {
        name: '{{name1}}',
        content: {
          text: 'Open the terminal and run "ls -la"',
        },
      },
      {
        name: '{{name2}}',
        content: {
          text: '🖥️ Starting CUA task: "Open the terminal and run "ls -la""',
          actions: ['CUA_RUN_TASK'],
        },
      },
    ],
  ],
};

/**
 * Extract a computer-use goal from the message.
 * For v1, we use the message text directly. A future enhancement could use
 * an LLM prompt to extract a cleaner goal from conversation context.
 */
function extractGoal(message: Memory): string | null {
  const text = message.content?.text?.trim();
  if (!text || text.length === 0) return null;
  return text;
}
