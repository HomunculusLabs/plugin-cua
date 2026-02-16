import {
  type IAgentRuntime,
  type Route,
  type RouteRequest,
  type RouteResponse,
  logger,
} from '@elizaos/core';
import { CuaComputerService } from './services/CuaComputerService.ts';

/**
 * Helper to get the CUA service from the runtime.
 */
function getService(runtime: IAgentRuntime): CuaComputerService {
  const service = runtime.getService('cua') as CuaComputerService | null;
  if (!service) {
    throw new Error('CUA service not available');
  }
  return service;
}

/**
 * GET /api/status
 * Returns current CUA service status.
 */
const statusRoute: Route = {
  name: 'cua-status',
  path: '/api/status',
  type: 'GET',
  handler: async (_req: RouteRequest, res: RouteResponse, runtime: IAgentRuntime) => {
    try {
      const service = getService(runtime);
      const status = service.getStatus();
      res.json({ ok: true, ...status });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },
};

/**
 * POST /api/run
 * Start a computer-use task.
 * Body: { goal: string, roomId?: string }
 */
const runRoute: Route = {
  name: 'cua-run',
  path: '/api/run',
  type: 'POST',
  handler: async (req: RouteRequest, res: RouteResponse, runtime: IAgentRuntime) => {
    try {
      const body = req.body as { goal?: string; roomId?: string } | undefined;
      const goal = body?.goal;
      if (!goal || typeof goal !== 'string') {
        res.status(400).json({ ok: false, error: 'Missing "goal" in request body' });
        return;
      }

      const roomId = body?.roomId ?? 'api-route';
      const service = getService(runtime);
      const result = await service.runTask(roomId, goal);

      res.json({ ok: true, result });
    } catch (err) {
      logger.error(`CUA route /api/run error: ${err}`);
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },
};

/**
 * POST /api/approve
 * Approve a pending safety check.
 * Body: { roomId: string }
 */
const approveRoute: Route = {
  name: 'cua-approve',
  path: '/api/approve',
  type: 'POST',
  handler: async (req: RouteRequest, res: RouteResponse, runtime: IAgentRuntime) => {
    try {
      const body = req.body as { roomId?: string } | undefined;
      const roomId = body?.roomId;
      if (!roomId) {
        res.status(400).json({ ok: false, error: 'Missing "roomId" in request body' });
        return;
      }

      const service = getService(runtime);
      const result = await service.approveLatest(roomId);
      res.json({ ok: true, result });
    } catch (err) {
      logger.error(`CUA route /api/approve error: ${err}`);
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },
};

/**
 * POST /api/cancel
 * Cancel a pending run.
 * Body: { roomId: string }
 */
const cancelRoute: Route = {
  name: 'cua-cancel',
  path: '/api/cancel',
  type: 'POST',
  handler: async (req: RouteRequest, res: RouteResponse, runtime: IAgentRuntime) => {
    try {
      const body = req.body as { roomId?: string } | undefined;
      const roomId = body?.roomId;
      if (!roomId) {
        res.status(400).json({ ok: false, error: 'Missing "roomId" in request body' });
        return;
      }

      const service = getService(runtime);
      await service.cancelLatest(roomId);
      res.json({ ok: true, status: 'cancelled' });
    } catch (err) {
      logger.error(`CUA route /api/cancel error: ${err}`);
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },
};

/**
 * GET /api/screenshot
 * Take a screenshot of the sandbox.
 */
const screenshotRoute: Route = {
  name: 'cua-screenshot',
  path: '/api/screenshot',
  type: 'GET',
  handler: async (_req: RouteRequest, res: RouteResponse, runtime: IAgentRuntime) => {
    try {
      const service = getService(runtime);
      const screenshotBase64 = await service.screenshotBase64();
      res.json({
        ok: true,
        screenshot: screenshotBase64,
        mimeType: 'image/png',
        timestamp: Date.now(),
      });
    } catch (err) {
      logger.error(`CUA route /api/screenshot error: ${err}`);
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },
};

/**
 * All CUA routes.
 * Eliza will namespace these under /${plugin.name}${route.path}.
 */
export const cuaRoutes: Route[] = [
  statusRoute,
  runRoute,
  approveRoute,
  cancelRoute,
  screenshotRoute,
];
