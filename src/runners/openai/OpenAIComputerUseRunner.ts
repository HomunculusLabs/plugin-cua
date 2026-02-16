import OpenAI from 'openai';
import type { Computer } from '@trycua/computer';
import { randomUUID } from 'node:crypto';
import { logger } from '@elizaos/core';
import { executeOpenAIAction } from './executeOpenAIAction.ts';
import type {
  ComputerUseRunner,
  ComputerUseStep,
  PendingSafetyApproval,
  RunResult,
} from '../types.ts';

/** Delay between executing an action and taking the next screenshot (ms). */
const POST_ACTION_DELAY_MS = 1000;

export interface OpenAIRunnerOptions {
  computer: Computer;
  openaiApiKey: string;
  model: string;
  autoAckSafetyChecks: boolean;
  roomId: string;
}

/**
 * OpenAI Responses API computer-use runner.
 *
 * Implements the observe → reason → act loop using the OpenAI `computer_use_preview` tool.
 */
export class OpenAIComputerUseRunner implements ComputerUseRunner {
  private computer: Computer;
  private openai: OpenAI;
  private model: string;
  private autoAckSafetyChecks: boolean;
  private roomId: string;

  /**
   * Map of runId → PendingSafetyApproval for paused runs.
   * Shared with the service so it can look up pending approvals.
   */
  private pendingApprovals = new Map<string, PendingSafetyApproval>();

  constructor(opts: OpenAIRunnerOptions) {
    this.computer = opts.computer;
    this.openai = new OpenAI({ apiKey: opts.openaiApiKey });
    this.model = opts.model;
    this.autoAckSafetyChecks = opts.autoAckSafetyChecks;
    this.roomId = opts.roomId;
  }

  // ── Public API ────────────────────────────────────────────────

  async run(goal: string, opts?: { maxSteps?: number }): Promise<RunResult> {
    const maxSteps = opts?.maxSteps ?? 30;
    const runId = randomUUID();
    const steps: ComputerUseStep[] = [];

    try {
      // 1. Get display dimensions
      const screenSize = await this.computer.interface.getScreenSize();
      const displayWidth = screenSize.width;
      const displayHeight = screenSize.height;

      // Determine environment string from OS type
      const environment = 'linux'; // Cloud sandboxes are typically linux

      const tools: OpenAI.Responses.Tool[] = [
        {
          type: 'computer_use_preview',
          display_width: displayWidth,
          display_height: displayHeight,
          environment,
        },
      ];

      // Helper to make non-streaming responses.create calls
      const createResponse = (
        input: OpenAI.Responses.ResponseInputItem[],
        previousResponseId?: string
      ) =>
        this.openai.responses.create({
          model: this.model,
          tools,
          truncation: 'auto',
          input,
          ...(previousResponseId ? { previous_response_id: previousResponseId } : {}),
        } as OpenAI.Responses.ResponseCreateParamsNonStreaming);

      // 2. Take initial screenshot
      const initialScreenshot = await this.computer.interface.screenshot();
      const initialScreenshotBase64 = initialScreenshot.toString('base64');

      // 3. First model call with the goal + screenshot
      let response = await createResponse([
        {
          role: 'user',
          content: [
            { type: 'input_text', text: goal },
            {
              type: 'input_image',
              image_url: `data:image/png;base64,${initialScreenshotBase64}`,
              detail: 'auto',
            },
          ],
        },
      ]);

      // 4. Loop until done or max steps reached
      for (let stepIndex = 0; stepIndex < maxSteps; stepIndex++) {
        const computerCalls = response.output.filter(
          (o): o is OpenAI.Responses.ResponseComputerToolCall => o.type === 'computer_call'
        );

        if (computerCalls.length === 0) {
          // No more computer calls — task complete
          const finalText = this.extractAssistantText(response);
          logger.info(`CUA: run complete after ${steps.length} steps`);
          return {
            status: 'completed',
            finalText,
            finalScreenshotBase64: steps.length > 0
              ? steps[steps.length - 1].screenshotAfterBase64
              : initialScreenshotBase64,
            steps,
          };
        }

        const call = computerCalls[0];
        const action = call.action;

        // Handle safety checks
        let ackChecks: OpenAI.Responses.ResponseComputerToolCall.PendingSafetyCheck[] = [];
        if (call.pending_safety_checks.length > 0) {
          if (this.autoAckSafetyChecks) {
            logger.warn('CUA: auto-acknowledging safety checks');
            ackChecks = call.pending_safety_checks;
          } else {
            // Pause and wait for approval
            const currentScreenshot = steps.length > 0
              ? steps[steps.length - 1].screenshotAfterBase64 || initialScreenshotBase64
              : initialScreenshotBase64;

            const pending: PendingSafetyApproval = {
              runId,
              roomId: this.roomId,
              createdAt: Date.now(),
              goal,
              previousResponseId: response.id,
              callId: call.call_id,
              action,
              pendingSafetyChecks: call.pending_safety_checks,
              screenshotBeforeBase64: currentScreenshot,
              stepsSoFar: [...steps],
            };

            this.pendingApprovals.set(runId, pending);

            logger.info(`CUA: paused for safety approval (runId=${runId})`);
            return {
              status: 'paused_for_approval',
              pending,
            };
          }
        }

        // Execute the action
        const step: ComputerUseStep = {
          index: stepIndex,
          action,
          startedAt: Date.now(),
        };

        try {
          await executeOpenAIAction(this.computer, action);
          step.finishedAt = Date.now();
        } catch (err) {
          step.finishedAt = Date.now();
          step.error = err instanceof Error ? err.message : String(err);
          steps.push(step);
          logger.error(`CUA: step ${stepIndex} failed: ${step.error}`);
          return {
            status: 'failed',
            error: `Step ${stepIndex} failed: ${step.error}`,
            steps,
          };
        }

        // Wait for UI to settle
        await new Promise((resolve) => setTimeout(resolve, POST_ACTION_DELAY_MS));

        // Take screenshot after action
        const newScreenshot = await this.computer.interface.screenshot();
        const newScreenshotBase64 = newScreenshot.toString('base64');
        step.screenshotAfterBase64 = newScreenshotBase64;
        steps.push(step);

        // Send screenshot back to model
        response = await createResponse(
          [
            {
              type: 'computer_call_output',
              call_id: call.call_id,
              acknowledged_safety_checks: ackChecks,
              output: {
                type: 'computer_screenshot',
                image_url: `data:image/png;base64,${newScreenshotBase64}`,
              },
            },
          ],
          response.id
        );
      }

      // Max steps reached
      logger.warn(`CUA: max steps (${maxSteps}) reached`);
      return {
        status: 'failed',
        error: `Maximum steps (${maxSteps}) reached without completing the task`,
        steps,
      };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      logger.error(`CUA: run failed: ${errorMsg}`);
      return {
        status: 'failed',
        error: errorMsg,
        steps: [],
      };
    }
  }

  async approve(runId: string): Promise<RunResult> {
    const pending = this.pendingApprovals.get(runId);
    if (!pending) {
      return {
        status: 'failed',
        error: `No pending approval found for runId=${runId}`,
        steps: [],
      };
    }

    this.pendingApprovals.delete(runId);

    try {
      // Get display dimensions
      const screenSize = await this.computer.interface.getScreenSize();

      const tools: OpenAI.Responses.Tool[] = [
        {
          type: 'computer_use_preview',
          display_width: screenSize.width,
          display_height: screenSize.height,
          environment: 'linux',
        },
      ];

      const createResponse = (
        input: OpenAI.Responses.ResponseInputItem[],
        previousResponseId?: string
      ) =>
        this.openai.responses.create({
          model: this.model,
          tools,
          truncation: 'auto',
          input,
          ...(previousResponseId ? { previous_response_id: previousResponseId } : {}),
        } as OpenAI.Responses.ResponseCreateParamsNonStreaming);

      // Execute the paused action first
      const step: ComputerUseStep = {
        index: pending.stepsSoFar.length,
        action: pending.action,
        startedAt: Date.now(),
      };

      await executeOpenAIAction(
        this.computer,
        pending.action as OpenAI.Responses.ResponseComputerToolCall['action']
      );
      step.finishedAt = Date.now();

      await new Promise((resolve) => setTimeout(resolve, POST_ACTION_DELAY_MS));

      // Screenshot after the approved action
      const newScreenshot = await this.computer.interface.screenshot();
      const newScreenshotBase64 = newScreenshot.toString('base64');
      step.screenshotAfterBase64 = newScreenshotBase64;

      const steps = [...pending.stepsSoFar, step];

      // Continue the run
      let response = await createResponse(
        [
          {
            type: 'computer_call_output',
            call_id: pending.callId,
            acknowledged_safety_checks: pending.pendingSafetyChecks as OpenAI.Responses.ResponseComputerToolCall.PendingSafetyCheck[],
            output: {
              type: 'computer_screenshot',
              image_url: `data:image/png;base64,${newScreenshotBase64}`,
            },
          },
        ],
        pending.previousResponseId
      );

      // Continue the loop
      const maxRemainingSteps = 30 - steps.length;
      for (let i = 0; i < maxRemainingSteps; i++) {
        const computerCalls = response.output.filter(
          (o): o is OpenAI.Responses.ResponseComputerToolCall => o.type === 'computer_call'
        );

        if (computerCalls.length === 0) {
          const finalText = this.extractAssistantText(response);
          return {
            status: 'completed',
            finalText,
            finalScreenshotBase64: steps[steps.length - 1].screenshotAfterBase64,
            steps,
          };
        }

        const call = computerCalls[0];

        // Handle further safety checks
        let ackChecks: OpenAI.Responses.ResponseComputerToolCall.PendingSafetyCheck[] = [];
        if (call.pending_safety_checks.length > 0) {
          if (this.autoAckSafetyChecks) {
            ackChecks = call.pending_safety_checks;
          } else {
            const currentScreenshot = steps[steps.length - 1].screenshotAfterBase64 || '';
            const newPending: PendingSafetyApproval = {
              runId,
              roomId: pending.roomId,
              createdAt: Date.now(),
              goal: pending.goal,
              previousResponseId: response.id,
              callId: call.call_id,
              action: call.action,
              pendingSafetyChecks: call.pending_safety_checks,
              screenshotBeforeBase64: currentScreenshot,
              stepsSoFar: [...steps],
            };
            this.pendingApprovals.set(runId, newPending);
            return { status: 'paused_for_approval', pending: newPending };
          }
        }

        const nextStep: ComputerUseStep = {
          index: steps.length,
          action: call.action,
          startedAt: Date.now(),
        };

        try {
          await executeOpenAIAction(this.computer, call.action);
          nextStep.finishedAt = Date.now();
        } catch (err) {
          nextStep.finishedAt = Date.now();
          nextStep.error = err instanceof Error ? err.message : String(err);
          steps.push(nextStep);
          return {
            status: 'failed',
            error: `Step ${nextStep.index} failed: ${nextStep.error}`,
            steps,
          };
        }

        await new Promise((resolve) => setTimeout(resolve, POST_ACTION_DELAY_MS));

        const nextScreenshot = await this.computer.interface.screenshot();
        const nextScreenshotBase64 = nextScreenshot.toString('base64');
        nextStep.screenshotAfterBase64 = nextScreenshotBase64;
        steps.push(nextStep);

        response = await createResponse(
          [
            {
              type: 'computer_call_output',
              call_id: call.call_id,
              acknowledged_safety_checks: ackChecks,
              output: {
                type: 'computer_screenshot',
                image_url: `data:image/png;base64,${nextScreenshotBase64}`,
              },
            },
          ],
          response.id
        );
      }

      return {
        status: 'failed',
        error: 'Maximum steps reached after approval',
        steps,
      };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      return {
        status: 'failed',
        error: errorMsg,
        steps: pending.stepsSoFar,
      };
    }
  }

  async cancel(runId: string): Promise<void> {
    this.pendingApprovals.delete(runId);
    logger.info(`CUA: cancelled run ${runId}`);
  }

  // ── Internal ──────────────────────────────────────────────────

  /** Get pending approval by runId (used by the service layer). */
  getPending(runId: string): PendingSafetyApproval | undefined {
    return this.pendingApprovals.get(runId);
  }

  /** Get pending approval by roomId. */
  getPendingByRoom(roomId: string): PendingSafetyApproval | undefined {
    for (const pending of this.pendingApprovals.values()) {
      if (pending.roomId === roomId) return pending;
    }
    return undefined;
  }

  /** Check if a room has a pending approval. */
  hasPendingForRoom(roomId: string): boolean {
    return this.getPendingByRoom(roomId) !== undefined;
  }

  /**
   * Extract final assistant text from a response that has no more computer calls.
   */
  private extractAssistantText(response: OpenAI.Responses.Response): string {
    const textOutputs = response.output.filter(
      (o): o is OpenAI.Responses.ResponseOutputMessage =>
        o.type === 'message' && o.role === 'assistant'
    );

    if (textOutputs.length === 0) return 'Task completed (no text response from model).';

    return textOutputs
      .flatMap((msg) =>
        msg.content
          .filter((c): c is OpenAI.Responses.ResponseOutputText => c.type === 'output_text')
          .map((c) => c.text)
      )
      .join('\n');
  }
}
