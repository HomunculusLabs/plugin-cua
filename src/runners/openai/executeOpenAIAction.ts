import type { Computer } from '@trycua/computer';
import type OpenAI from 'openai';
import { logger } from '@elizaos/core';

/**
 * Key name mapping from OpenAI key names to platform-level key names.
 */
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

/**
 * Normalize an OpenAI key name to a platform key name.
 */
function normalizeKey(key: string): string {
  return KEY_MAP[key.toLowerCase()] ?? key;
}

/**
 * Execute a single OpenAI computer-use action against a CUA Computer.
 *
 * Based on the CUA example helper but expanded to cover the full action union:
 * click, double_click, drag, keypress, scroll, type, wait, screenshot, move.
 */
export async function executeOpenAIAction(
  computer: Computer,
  action: OpenAI.Responses.ResponseComputerToolCall['action']
): Promise<void> {
  switch (action.type) {
    case 'click': {
      const { x, y, button } = action;
      logger.debug(`CUA: click at (${x}, ${y}) button=${button}`);
      await computer.interface.moveCursor(x, y);
      if (button === 'right') {
        await computer.interface.rightClick();
      } else if (button === 'wheel') {
        // Middle-click: moveCursor is already done, use mouseDown/Up with middle
        await computer.interface.mouseDown(x, y, 'middle');
        await computer.interface.mouseUp(x, y, 'middle');
      } else {
        await computer.interface.leftClick();
      }
      break;
    }

    case 'double_click': {
      const { x, y } = action;
      logger.debug(`CUA: double_click at (${x}, ${y})`);
      await computer.interface.moveCursor(x, y);
      await computer.interface.doubleClick();
      break;
    }

    case 'drag': {
      const { path } = action;
      if (path && path.length >= 2) {
        logger.debug(`CUA: drag path with ${path.length} points`);
        // Convert OpenAI {x, y} path objects to [number, number][] tuples
        const pathTuples: Array<[number, number]> = path.map(
          (p) => [p.x, p.y] as [number, number]
        );
        await computer.interface.drag(pathTuples, 'left');
      } else {
        logger.warn('CUA: drag action with insufficient path points, skipping');
      }
      break;
    }

    case 'keypress': {
      const { keys } = action;
      for (const key of keys) {
        const mapped = normalizeKey(key);
        logger.debug(`CUA: keypress "${key}" → "${mapped}"`);
        await computer.interface.pressKey(mapped);
      }
      break;
    }

    case 'scroll': {
      const { x, y, scroll_x, scroll_y } = action;
      logger.debug(`CUA: scroll at (${x}, ${y}) dx=${scroll_x} dy=${scroll_y}`);
      await computer.interface.moveCursor(x, y);
      await computer.interface.scroll(scroll_x, scroll_y);
      break;
    }

    case 'type': {
      const { text } = action;
      logger.debug(`CUA: type "${text.substring(0, 50)}${text.length > 50 ? '…' : ''}"`);
      await computer.interface.typeText(text);
      break;
    }

    case 'move': {
      const { x, y } = action as { type: 'move'; x: number; y: number };
      logger.debug(`CUA: move cursor to (${x}, ${y})`);
      await computer.interface.moveCursor(x, y);
      break;
    }

    case 'wait': {
      logger.debug('CUA: wait 3s');
      await new Promise((resolve) => setTimeout(resolve, 3000));
      break;
    }

    case 'screenshot': {
      // Usually a no-op — the main loop takes a screenshot every iteration.
      logger.debug('CUA: screenshot (handled by loop)');
      break;
    }

    default: {
      logger.warn(`CUA: unrecognized action type: ${(action as { type: string }).type}`);
      break;
    }
  }
}
