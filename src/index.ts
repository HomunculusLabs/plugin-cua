/**
 * @elizaos/plugin-cua
 *
 * CUA (Computer Use Agent) plugin for ElizaOS.
 * Provides computer-use automation via CUA cloud sandboxes.
 */
import { cuaPlugin } from './plugin.ts';

export { cuaPlugin } from './plugin.ts';
export { CuaComputerService } from './services/CuaComputerService.ts';
export { cuaRunTaskAction } from './actions/runTask.ts';
export { cuaApproveAction } from './actions/approve.ts';
export { cuaCancelAction } from './actions/cancel.ts';
export { cuaScreenshotAction } from './actions/screenshot.ts';
export { cuaStatusProvider } from './providers/status.ts';
export { cuaRoutes } from './routes.ts';
export { ElizaModelRunner } from './runners/eliza/ElizaModelRunner.ts';

export type {
  ComputerUseStep,
  PendingSafetyApproval,
  RunCompleted,
  RunPaused,
  RunFailed,
  RunResult,
  ComputerUseRunner,
} from './runners/types.ts';

export type { NormalizedCuaConfig } from './config.ts';

export default cuaPlugin;
