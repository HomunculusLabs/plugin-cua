/**
 * Provider-agnostic computer-use runner using Eliza's runtime.useModel().
 *
 * Instead of calling OpenAI's Responses API directly, this runner uses
 * whatever IMAGE_DESCRIPTION model provider is configured in the Eliza
 * runtime. It sends screenshots as base64 data URLs and asks the model
 * to return structured JSON actions.
 *
 * This means CUA works with Anthropic, OpenAI, Google, OpenRouter, or any
 * other vision-capable provider that Eliza has loaded.
 */

import { type IAgentRuntime, ModelType, logger } from '@elizaos/core';
import type {
  ComputerUseRunner,
  ComputerUseStep,
  PendingSafetyApproval,
  RunResult,
} from '../types.ts';

/** The action types the model can return. */
export interface CuaAction {
  type:
    | 'click'
    | 'double_click'
    | 'type'
    | 'keypress'
    | 'scroll'
    | 'move'
    | 'drag'
    | 'wait'
    | 'screenshot'
    | 'done';
  x?: number;
  y?: number;
  button?: 'left' | 'right' | 'middle';
  text?: string;
  keys?: string[];
  scroll_x?: number;
  scroll_y?: number;
  path?: Array<{ x: number; y: number }>;
  /** Final assistant message when type=done */
  message?: string;
}

/** Delay between executing an action and taking the next screenshot (ms). */
const POST_ACTION_DELAY_MS = 1000;

/**
 * Build the vision prompt. The model receives this as the "prompt" alongside
 * the screenshot image. It must respond with ONLY a JSON action object.
 */
function buildActionPrompt(
  goal: string,
  screenSize: { width: number; height: number },
  history: string[],
  stepIndex: number,
): string {
  const historyBlock =
    history.length > 0
      ? `\nPrevious steps:\n${history.slice(-10).join('\n')}\n`
      : '';

  return `You are a computer-use agent controlling a ${screenSize.width}×${screenSize.height} desktop.

TASK: ${goal}
${historyBlock}
Step: ${stepIndex}

Look at the screenshot and decide your NEXT action. Reply with ONLY a JSON object, no other text.

Available actions:
{"type":"click","x":N,"y":N,"button":"left|right"}
{"type":"double_click","x":N,"y":N}
{"type":"type","text":"..."}
{"type":"keypress","keys":["key1","key2"]}
{"type":"scroll","x":N,"y":N,"scroll_x":N,"scroll_y":N}
{"type":"move","x":N,"y":N}
{"type":"drag","path":[{"x":N,"y":N},{"x":N,"y":N}]}
{"type":"wait"}
{"type":"done","message":"summary of what was accomplished"}

Key names: return, tab, escape, backspace, delete, up, down, left, right, space, command, control, alt, shift.
Coordinates are screen pixels, origin top-left.
When the task is complete, respond with {"type":"done","message":"..."}.
Respond with ONLY the JSON object:`;
}

/** Shape of the computer interface (subset used by this runner). */
export interface ComputerInterface {
  screenshot(): Promise<Buffer>;
  getScreenSize(): Promise<{ width: number; height: number }>;
  leftClick(x?: number, y?: number): Promise<void>;
  rightClick(x?: number, y?: number): Promise<void>;
  doubleClick(x?: number, y?: number): Promise<void>;
  moveCursor(x: number, y: number): Promise<void>;
  mouseDown(x?: number, y?: number, button?: string): Promise<void>;
  mouseUp(x?: number, y?: number, button?: string): Promise<void>;
  typeText(text: string): Promise<void>;
  pressKey(key: string): Promise<void>;
  hotkey(...keys: string[]): Promise<void>;
  scroll(x: number, y: number): Promise<void>;
  drag(path: Array<[number, number]>, button?: string): Promise<void>;
}

export interface ElizaRunnerOptions {
  runtime: IAgentRuntime;
  computerInterface: ComputerInterface;
  roomId: string;
}

export class ElizaModelRunner implements ComputerUseRunner {
  private runtime: IAgentRuntime;
  private iface: ComputerInterface;
  private roomId: string;

  constructor(opts: ElizaRunnerOptions) {
    this.runtime = opts.runtime;
    this.iface = opts.computerInterface;
    this.roomId = opts.roomId;
  }

  // ── Public API (ComputerUseRunner) ────────────────────────────

  async run(goal: string, opts?: { maxSteps?: number }): Promise<RunResult> {
    const maxSteps = opts?.maxSteps ?? 30;
    const steps: ComputerUseStep[] = [];
    const history: string[] = [];

    try {
      const screenSize = await this.iface.getScreenSize();

      for (let stepIndex = 0; stepIndex < maxSteps; stepIndex++) {
        // 1. Take screenshot
        const screenshotBuf = await this.iface.screenshot();
        const screenshotBase64 = screenshotBuf.toString('base64');
        const imageUrl = `data:image/png;base64,${screenshotBase64}`;

        // 2. Build the prompt
        const prompt = buildActionPrompt(goal, screenSize, history, stepIndex);

        // 3. Call the vision model via Eliza's IMAGE_DESCRIPTION
        let responseText: string;
        try {
          responseText = await this.callVisionModel(imageUrl, prompt);
        } catch (modelErr) {
          logger.error(`CUA: vision model call failed at step ${stepIndex}: ${modelErr}`);
          return {
            status: 'failed',
            error: `Model call failed: ${modelErr instanceof Error ? modelErr.message : String(modelErr)}`,
            steps,
          };
        }

        // 4. Parse the action from the model response
        let action: CuaAction;
        try {
          action = parseAction(responseText);
        } catch {
          logger.warn(
            `CUA: could not parse action at step ${stepIndex}. Response: ${responseText.substring(0, 200)}`,
          );
          history.push(`Step ${stepIndex}: Model returned unparseable response, retrying.`);
          continue;
        }

        logger.info(
          `CUA: step ${stepIndex} → ${action.type}${action.type === 'done' ? '' : ` ${JSON.stringify(action).substring(0, 80)}`}`,
        );

        // 5. Done?
        if (action.type === 'done') {
          return {
            status: 'completed',
            finalText: action.message ?? 'Task completed.',
            finalScreenshotBase64: screenshotBase64,
            steps,
          };
        }

        // 6. Execute
        const step: ComputerUseStep = {
          index: stepIndex,
          action,
          startedAt: Date.now(),
        };

        try {
          await executeAction(this.iface, action);
          step.finishedAt = Date.now();
        } catch (execErr) {
          step.finishedAt = Date.now();
          step.error = execErr instanceof Error ? execErr.message : String(execErr);
          steps.push(step);
          logger.error(`CUA: step ${stepIndex} failed: ${step.error}`);
          return { status: 'failed', error: `Step ${stepIndex} failed: ${step.error}`, steps };
        }

        // Wait for UI to settle
        await new Promise((r) => setTimeout(r, POST_ACTION_DELAY_MS));

        // Post-action screenshot
        const postBuf = await this.iface.screenshot();
        step.screenshotAfterBase64 = postBuf.toString('base64');
        steps.push(step);

        history.push(`Step ${stepIndex}: ${action.type} — OK`);
      }

      return {
        status: 'failed',
        error: `Maximum steps (${maxSteps}) reached without completing the task`,
        steps,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(`CUA: run failed: ${msg}`);
      return { status: 'failed', error: msg, steps: [] };
    }
  }

  /** No safety-pause concept in the Eliza runner. */
  async approve(_runId: string): Promise<RunResult> {
    return {
      status: 'failed',
      error: 'Approve not applicable to Eliza model runner',
      steps: [],
    };
  }

  async cancel(_runId: string): Promise<void> {
    logger.info('CUA: run cancelled');
  }

  /** Eliza runner has no pending approval mechanism. */
  getPendingByRoom(_roomId: string): PendingSafetyApproval | undefined {
    return undefined;
  }

  hasPendingForRoom(_roomId: string): boolean {
    return false;
  }

  // ── Vision model call ─────────────────────────────────────────

  /**
   * Call the runtime's IMAGE_DESCRIPTION model with a screenshot and prompt.
   *
   * IMAGE_DESCRIPTION is the Eliza model type that supports multimodal
   * vision input (text + image). All major provider plugins implement it:
   * - plugin-openai: uses chat completions with image_url content
   * - plugin-openrouter: uses AI SDK generateText with image content
   * - plugin-anthropic: uses Claude vision API
   *
   * The return shape varies by provider:
   * - OpenAI: { title: string, description: string }
   * - OpenRouter: string
   *
   * We normalize both to a plain string for JSON parsing.
   */
  private async callVisionModel(imageUrl: string, prompt: string): Promise<string> {
    const result = await this.runtime.useModel(ModelType.IMAGE_DESCRIPTION, {
      imageUrl,
      prompt,
    });

    // Normalize provider-specific return shapes
    if (typeof result === 'string') {
      return result;
    }
    if (result && typeof result === 'object') {
      // OpenAI returns { title, description }
      if ('description' in result) {
        return (result as { description: string }).description;
      }
      // Fallback: stringify
      return JSON.stringify(result);
    }
    throw new Error(`Unexpected IMAGE_DESCRIPTION result type: ${typeof result}`);
  }
}

// ── Action parsing ────────────────────────────────────────────────

/** Key name normalization for cross-platform compatibility. */
const KEY_MAP: Record<string, string> = {
  enter: 'return',
  return: 'return',
  space: 'space',
  tab: 'tab',
  escape: 'escape',
  backspace: 'backspace',
  delete: 'delete',
  arrowup: 'up',
  arrowdown: 'down',
  arrowleft: 'left',
  arrowright: 'right',
  home: 'home',
  end: 'end',
  pageup: 'pageup',
  pagedown: 'pagedown',
};

function normalizeKey(k: string): string {
  return KEY_MAP[k.toLowerCase()] ?? k;
}

/**
 * Parse a CuaAction from model response text.
 * Handles raw JSON, markdown code blocks, and JSON embedded in prose.
 */
function parseAction(text: string): CuaAction {
  const cleaned = text.trim();

  // Direct parse
  try {
    return JSON.parse(cleaned) as CuaAction;
  } catch {
    /* continue */
  }

  // Markdown code block
  const codeBlock = cleaned.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
  if (codeBlock) {
    return JSON.parse(codeBlock[1].trim()) as CuaAction;
  }

  // JSON object anywhere in text
  const obj = cleaned.match(/\{[\s\S]*\}/);
  if (obj) {
    return JSON.parse(obj[0]) as CuaAction;
  }

  throw new Error(`No JSON found in: ${cleaned.substring(0, 200)}`);
}

/**
 * Execute a CuaAction against a computer interface.
 */
async function executeAction(iface: ComputerInterface, action: CuaAction): Promise<void> {
  switch (action.type) {
    case 'click': {
      const { x = 0, y = 0, button } = action;
      await iface.moveCursor(x, y);
      if (button === 'right') await iface.rightClick();
      else await iface.leftClick();
      break;
    }
    case 'double_click': {
      const { x = 0, y = 0 } = action;
      await iface.moveCursor(x, y);
      await iface.doubleClick();
      break;
    }
    case 'type': {
      if (action.text) await iface.typeText(action.text);
      break;
    }
    case 'keypress': {
      if (action.keys && action.keys.length > 0) {
        if (action.keys.length > 1) {
          await iface.hotkey(...action.keys.map(normalizeKey));
        } else {
          await iface.pressKey(normalizeKey(action.keys[0]));
        }
      }
      break;
    }
    case 'scroll': {
      const { x = 0, y = 0, scroll_x = 0, scroll_y = 0 } = action;
      await iface.moveCursor(x, y);
      await iface.scroll(scroll_x, scroll_y);
      break;
    }
    case 'move': {
      await iface.moveCursor(action.x ?? 0, action.y ?? 0);
      break;
    }
    case 'drag': {
      if (action.path && action.path.length >= 2) {
        const tuples: Array<[number, number]> = action.path.map((p) => [p.x, p.y]);
        await iface.drag(tuples, 'left');
      }
      break;
    }
    case 'wait': {
      await new Promise((r) => setTimeout(r, 3000));
      break;
    }
    case 'screenshot': {
      // No-op — the loop takes screenshots every iteration
      break;
    }
    default:
      logger.warn(`CUA: unrecognized action type: ${(action as { type: string }).type}`);
  }
}
