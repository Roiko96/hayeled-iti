// Shared types — used by the Worker (server) and by the web client.

export type Role = 'parent' | 'guardian' | 'caregiver' | 'emergency';

export interface Pos {
  lat: number;
  lng: number;
  acc: number; // accuracy radius in metres
  speed: number | null; // m/s, null when the device does not report it
  ts: number;
}

export interface Member {
  id: string;
  name: string;
  role: Role;
  phone?: string;
  color: string;
  pos?: Pos;
  seenAt?: number;
  battery?: number | null;
  createdAt: number;
}

export type ChildStatus = 'unknown' | 'home' | 'with' | 'car' | 'place' | 'outing';

export interface ChildState {
  status: ChildStatus;
  memberId?: string;
  placeId?: string;
  since: number;
  by?: string; // who confirmed this state
  note?: string;
}

export interface Routine {
  enabled: boolean;
  placeId: string;
  days: number[]; // 0 = Sunday
  arriveBy: string; // "HH:MM" local time
  pickupBy: string;
}

export interface Child {
  id: string;
  name: string;
  emoji: string;
  color: string;
  birth?: string;
  state: ChildState;
  routine?: Routine;
  skipDate?: string; // "YYYY-MM-DD": not attending today
  chk?: { date: string; arrival?: 'ok' | 'asked'; pickup?: 'ok' | 'asked' };
  device?: { key: string; pairedAt: number };
  pos?: Pos;
  seenAt?: number;
  battery?: number | null;
  lowBat?: boolean;
  inPlace?: string;
}

export type PlaceKind = 'home' | 'gan' | 'school' | 'playground' | 'other';

export interface Place {
  id: string;
  name: string;
  kind: PlaceKind;
  lat: number;
  lng: number;
  radius: number;
  staffKey?: string;
}

export type WatchKind = 'drive' | 'outing' | 'arrival' | 'pickup' | 'handoff' | 'sos';
export type WatchPhase = 'active' | 'ask' | 'done';
export type AskReason =
  | 'stopped' | 'arrived' | 'eta' | 'lost' | 'checkin' | 'manual'
  | 'far' | 'left' | 'headcount' | 'routine' | 'absent' | 'handoff' | 'sos';

/**
 * A "watch" is one open responsibility: somebody is accountable for these
 * children until a person explicitly confirms where each child is.
 * level: 0 = quiet question, 1 = alarm on the responsible phone,
 *        2 = whole family alerted, 3 = emergency contacts too.
 */
export interface Watch {
  id: string;
  kind: WatchKind;
  phase: WatchPhase;
  level: 0 | 1 | 2 | 3;
  reason?: AskReason;
  memberId: string;
  toMemberId?: string;
  fromChildId?: string; // SOS pressed on a child's device
  childIds: string[];
  placeId?: string;
  startedAt: number;
  askedAt?: number;
  nextEscAt?: number;
  lastNotifyAt?: number;
  etaAt?: number;
  checkAt?: number;
  checkEveryMin?: number;
  everMoved?: boolean;
  stopAt?: number;
  fastCount?: number;
  walkedAway?: boolean;
  anchor?: { lat: number; lng: number };
  farSince?: number;
  farChildIds?: string[];
  audience: string[];
  endedAt?: number;
  endedBy?: string;
  endText?: string;
}

export interface Contact { name: string; phone: string }

export interface Settings {
  confirmSec: number; // quiet question -> alarm on the responsible phone
  alarmSec: number; // alarm -> whole family
  familySec: number; // family -> emergency contacts
  stopSec: number; // car standing still this long = "arrived?"
  lostSec: number; // no signal from the driver's phone this long = ask
  walkAwayM: number; // distance from the parked car that triggers the alarm
  nearM: number; // max parent<->child distance on an outing
  leaveM: number; // leaving the outing spot
  repeatSec: number;
  contacts: Contact[];
  tz: string;
}

export interface LogEvent {
  id?: number;
  ts: number;
  level: 'info' | 'ok' | 'warn' | 'alarm';
  text: string;
  childIds?: string[];
}

export interface FamilyState {
  family: { id: string; name: string; createdAt: number };
  members: Record<string, Member>;
  children: Record<string, Child>;
  places: Record<string, Place>;
  watches: Record<string, Watch>;
  settings: Settings;
}

export interface Notice {
  to: string[];
  title: string;
  body: string;
  level: 'info' | 'ok' | 'ask' | 'alarm';
  tag: string;
  watchId?: string;
}

export interface Fx { notices: Notice[]; log: LogEvent[] }

export type Outcome =
  | { to: 'me' }
  | { to: 'home' }
  | { to: 'place'; placeId: string }
  | { to: 'member'; memberId: string };

// ---- what the client receives ----

export type PublicChild = Omit<Child, 'device'> & { device?: { pairedAt: number } };
export type PublicPlace = Omit<Place, 'staffKey'> & { hasStaffLink: boolean };

export interface Snapshot {
  kind: 'member';
  now: number;
  me: string;
  family: FamilyState['family'];
  members: Member[];
  children: PublicChild[];
  places: PublicPlace[];
  watches: Watch[];
  settings: Settings;
  log: LogEvent[];
}

export interface ChildSnapshot {
  kind: 'child';
  now: number;
  familyName: string;
  child: { id: string; name: string; emoji: string; color: string; state: ChildState };
  holder?: { name: string; phone?: string };
  sos: boolean;
}

export interface StaffSnapshot {
  kind: 'staff';
  now: number;
  familyName: string;
  place: { id: string; name: string };
  children: { id: string; name: string; emoji: string; color: string; mark: 'in' | 'out' | 'home'; since: number; expected: boolean }[];
}
