/**
 * Represents a single step in a computer-use execution.
 */
export interface ComputerUseStep {
  /** Step index (0-based) */
  index: number;
  /** Normalized action shape from the model */
  action: unknown;
  /** Epoch ms when step started */
  startedAt: number;
  /** Epoch ms when step finished */
  finishedAt?: number;
  /** Base64-encoded screenshot taken after this step */
  screenshotAfterBase64?: string;
  /** Error message if this step failed */
  error?: string;
}

/**
 * State for a run that is paused waiting for safety approval.
 */
export interface PendingSafetyApproval {
  /** Unique run identifier */
  runId: string;
  /** Eliza room ID that triggered this run */
  roomId: string;
  /** Epoch ms when the pause was created */
  createdAt: number;
  /** The original goal text */
  goal: string;

  // OpenAI continuation info
  /** The response ID to continue from */
  previousResponseId: string;
  /** The call ID requiring acknowledgment */
  callId: string;
  /** The action that triggered the safety check */
  action: unknown;
  /** Array of pending safety checks from OpenAI */
  pendingSafetyChecks: unknown[];

  // UX / debug
  /** Screenshot taken before the paused action */
  screenshotBeforeBase64: string;
  /** Steps completed so far */
  stepsSoFar: ComputerUseStep[];
}

// --- Run result discriminated union ---

export interface RunCompleted {
  status: 'completed';
  /** Final assistant text from the model */
  finalText: string;
  /** Final screenshot (base64) */
  finalScreenshotBase64?: string;
  /** All steps executed */
  steps: ComputerUseStep[];
}

export interface RunPaused {
  status: 'paused_for_approval';
  /** Pending approval data */
  pending: PendingSafetyApproval;
}

export interface RunFailed {
  status: 'failed';
  /** Error description */
  error: string;
  /** Steps completed before failure */
  steps: ComputerUseStep[];
}

export type RunResult = RunCompleted | RunPaused | RunFailed;

/**
 * Strategy interface for computer-use runners.
 * Implementations handle the observe→reason→act loop with a specific model provider.
 */
export interface ComputerUseRunner {
  /**
   * Run a computer-use task.
   * @param goal Natural-language goal
   * @param opts Optional overrides
   */
  run(goal: string, opts?: { maxSteps?: number }): Promise<RunResult>;

  /**
   * Approve a paused safety check and continue execution.
   * @param runId The paused run's ID
   */
  approve(runId: string): Promise<RunResult>;

  /**
   * Cancel a pending or running task.
   * @param runId The run to cancel
   */
  cancel(runId: string): Promise<void>;

  /**
   * Get pending safety approval for a room.
   * Returns undefined if no pending approval or if the runner doesn't support safety pauses.
   */
  getPendingByRoom(roomId: string): PendingSafetyApproval | undefined;

  /**
   * Check if a room has a pending safety approval.
   */
  hasPendingForRoom(roomId: string): boolean;
}
