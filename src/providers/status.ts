import {
  type IAgentRuntime,
  type Memory,
  type Provider,
  type ProviderResult,
  type State,
} from '@elizaos/core';
import { CuaComputerService } from '../services/CuaComputerService.ts';

/**
 * CUA_STATUS provider.
 *
 * Exposes the current state of the CUA sandbox connection, pending approvals,
 * and last run information. This context helps the agent understand what's
 * happening with computer-use tasks.
 */
export const cuaStatusProvider: Provider = {
  name: 'CUA_STATUS',
  description:
    'Provides the current CUA computer-use status: sandbox connection, ' +
    'pending safety approvals, and recent run results.',

  get: async (
    runtime: IAgentRuntime,
    _message: Memory,
    _state: State | undefined
  ): Promise<ProviderResult> => {
    const service = runtime.getService('cua') as CuaComputerService | null;

    if (!service) {
      return {
        text: 'CUA plugin is not active (service not found).',
        values: { cuaConnected: false },
        data: { available: false },
      };
    }

    const status = service.getStatus();
    const lines: string[] = [];

    lines.push(`CUA Sandbox: ${status.sandboxName} (${status.osType})`);
    lines.push(`Connected: ${status.connected ? 'yes' : 'no'}`);

    if (status.pendingRooms.length > 0) {
      lines.push(
        `Pending safety approvals: ${status.pendingRooms.length} room(s) waiting for approval`
      );
    }

    const roomEntries = Object.entries(status.lastRunByRoom);
    if (roomEntries.length > 0) {
      lines.push('Recent runs:');
      for (const [room, entry] of roomEntries) {
        const ago = Math.round((Date.now() - entry.timestamp) / 1000);
        lines.push(`  Room ${room.substring(0, 8)}…: ${entry.status} (${ago}s ago)`);
      }
    }

    return {
      text: lines.join('\n'),
      values: {
        cuaConnected: status.connected,
        cuaSandboxName: status.sandboxName,
        cuaOsType: status.osType,
        cuaPendingApprovals: status.pendingRooms.length,
      },
      data: status,
    };
  },
};
