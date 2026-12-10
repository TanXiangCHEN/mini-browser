/** electron/manager/members.mjs 的类型声明。 */

export interface ManagerMember {
  id: string;
  name: string;
  kind: 'local' | 'peer';
  source: string;
  model: string;
  role?: string;
  capability: string;
  hasKey: boolean;
  hasToken?: boolean;
  ready: boolean;
  removable: boolean;
}

export declare const MEMBER_KINDS: readonly string[];
export declare const LOCAL_PREFIX: string;
export declare const PEER_PREFIX: string;

export declare function localMembersFromConnections(connections?: Record<string, unknown>[]): ManagerMember[];
export declare function peerMembersFromParticipants(participants?: Record<string, unknown>[]): ManagerMember[];
export declare function buildMembers(input?: {
  connections?: Record<string, unknown>[];
  participants?: Record<string, unknown>[];
}): ManagerMember[];
export declare function resolveSelection(
  members?: ManagerMember[],
  selected?: string[],
): { members: ManagerMember[]; channels: string[] };
export declare function manualConnectionId(suffix: string): string;
