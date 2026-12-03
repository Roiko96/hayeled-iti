import type { DirectoryDO } from './directory';
import type { FamilyDO } from './family';

export interface Env {
  FAMILY: DurableObjectNamespace<FamilyDO>;
  DIRECTORY: DurableObjectNamespace<DirectoryDO>;
  ASSETS: Fetcher;
  AUTH_SECRET: string;
  VAPID_PUBLIC?: string;
  VAPID_JWK?: string;
}

export interface Who { kind: 'member' | 'child' | 'staff'; id: string; key?: string }
