// What the views say about a delegation: a conversation with a coding agent in a sandbox, a turn at a time.
// Pure, as model.ts is: worked out from the delegation's fields alone.
import type { Entity } from '@graphcore/react-kernel';

import { firstLine } from './model';
import type { Tone } from './ui';

export const DELEGATION = 'sandbox.Delegation';

export type DelegationState = 'working' | 'waiting' | 'failed';

/** One turn: the message the agent was given, and how it answered. Each turn is a run of the sandbox. */
export interface Turn {
  run: string;
  message: string;
  reply?: string | null;
  error?: string | null;
  started_at: string | null;
  ended_at: string | null;
}

export interface DelegationEntity extends Entity {
  harness: string;
  cwd: string | null;
  session_id: string | null;
  /** The first message, and the delegation's name. */
  prompt: string;
  state: DelegationState;
  /** The run of the turn in progress. */
  working_run: string | null;
  /** Oldest first. */
  turns: Turn[];
}

export const HARNESS_LABEL: Record<string, string> = { claude: 'Claude Code' };

/** The coding agent's name as a person knows it. */
export const harnessName = (harness: string | null | undefined): string =>
  HARNESS_LABEL[harness ?? 'claude'] ?? harness ?? 'Claude Code';

export const DELEGATION_LABEL: Record<DelegationState, string> = {
  working: 'Working',
  waiting: 'Waiting for you',
  failed: 'Failed',
};

export const DELEGATION_TONE: Record<DelegationState, Tone> = {
  working: 'warn',
  waiting: 'good',
  failed: 'bad',
};

/** The state as the backend gives it, and `working` for one it does not know yet. */
export const delegationState = (delegation: Pick<DelegationEntity, 'state'>): DelegationState =>
  delegation.state in DELEGATION_LABEL ? delegation.state : 'working';

/** The delegation's name: the first line of its first message. */
export const delegationName = (delegation: Pick<DelegationEntity, 'prompt' | 'display_name'>): string =>
  firstLine(delegation.prompt) || (delegation.display_name as string | undefined) || 'Untitled delegation';

/** Whether a turn is the one still going. */
export const isOpen = (turn: Turn): boolean => !turn.ended_at && !turn.reply && !turn.error;

/** The latest answer in one line: its last reply, else its last error, else nothing. */
export function latestReply(delegation: Pick<DelegationEntity, 'turns'>): string {
  const turns = delegation.turns ?? [];
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index];
    if (turn.reply) return firstLine(turn.reply);
    if (turn.error) return firstLine(turn.error);
  }
  return '';
}

/** When the delegation began: its first turn's start. */
export const startedAt = (delegation: Pick<DelegationEntity, 'turns'>): string | null => delegation.turns?.[0]?.started_at ?? null;

const time = (iso: string | null): number => (iso ? Date.parse(iso) || 0 : 0);

export const delegationsNewestFirst = <T extends Pick<DelegationEntity, 'turns' | 'entity_id'>>(delegations: T[]): T[] =>
  [...delegations].sort((a, b) => time(startedAt(b)) - time(startedAt(a)) || b.entity_id.localeCompare(a.entity_id));
