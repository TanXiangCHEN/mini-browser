export interface GuestProfile {
  id?: string;
  name?: string;
  role?: string;
  hint?: string;
  capability?: string;
  model?: string;
  project?: string;
  hasToken?: boolean;
  joinToken?: string;
  [key: string]: unknown;
}

export interface PeerMatch {
  id: string;
  name: string;
  role: string;
  capability: string;
  owner: string;
  score: number;
}

export interface PeerTask {
  label?: string;
  title?: string;
  project?: string;
  [key: string]: unknown;
}

export function capabilityOfGuest(participant?: GuestProfile): string;
export function preferredCapabilities(task?: PeerTask): string[];
export function matchPeer(task?: PeerTask, participants?: GuestProfile[]): PeerMatch | null;
