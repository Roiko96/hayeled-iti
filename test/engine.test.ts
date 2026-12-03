import { describe as suite, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS, keepGoing, newFx, onChildLocation, onMemberLocation, overall, park, resolve,
  sos, staffMark, startDrive, startHandoff, startOuting, tick, UserError,
} from '../src/engine';
import type { FamilyState, Fx, Pos } from '../src/types';

const SEC = 1000, MIN = 60_000;
// Sunday 2026-12-06 07:00 in Israel (UTC+2)
const T0 = Date.UTC(2026, 11, 6, 5, 0, 0);
const HOME = { lat: 32.08, lng: 34.78 };
const GAN = { lat: 32.1, lng: 34.8 };

function family(): FamilyState {
  return {
    family: { id: 'f', name: 'כהן', createdAt: T0 },
    members: {
      dad: { id: 'dad', name: 'אבא', role: 'parent', color: '#000', createdAt: T0 },
      mom: { id: 'mom', name: 'אמא', role: 'parent', color: '#000', createdAt: T0 },
      nb: { id: 'nb', name: 'שכנה', role: 'emergency', color: '#000', createdAt: T0 },
    },
    children: {
      noa: { id: 'noa', name: 'נועה', emoji: '🐥', color: '#000', state: { status: 'home', since: T0 } },
      ben: { id: 'ben', name: 'בן', emoji: '🦁', color: '#000', state: { status: 'home', since: T0 } },
    },
    places: {
      home: { id: 'home', name: 'הבית', kind: 'home', ...HOME, radius: 80 },
      gan: { id: 'gan', name: 'גן שושנים', kind: 'gan', ...GAN, radius: 80 },
    },
    watches: {},
    settings: { ...DEFAULT_SETTINGS },
  };
}
const pos = (p: { lat: number; lng: number }, ts: number, speed: number | null = 0): Pos => ({ ...p, acc: 8, speed, ts });
const north = (p: { lat: number; lng: number }, m: number) => ({ lat: p.lat + m / 111_320, lng: p.lng });
const run = (s: FamilyState, now: number) => { const fx = newFx(); const next = tick(s, fx, now); return { fx, next }; };
const sentTo = (fx: Fx) => [...new Set(fx.notices.filter((n) => n.level === 'alarm' || n.level === 'ask').flatMap((n) => n.to))].sort();

suite('drive — the forgotten-in-car scenario', () => {
  it('escalates driver -> family -> emergency when nobody confirms', () => {
    const s = family();
    const w = startDrive(s, newFx(), T0, 'dad', { childIds: ['noa'], etaMin: 20 });
    expect(s.children.noa.state.status).toBe('car');
    expect(overall(Object.values(s.watches))).toBe('active');

    // the phone goes completely silent (battery died / app closed) — the server clock still fires
    let r = run(s, T0 + 19 * MIN);
    expect(w.phase).toBe('active');
    expect(r.next).toBe(T0 + 20 * MIN);

    r = run(s, T0 + 20 * MIN);
    expect(w.phase).toBe('ask');
    expect(w.level).toBe(0);
    expect(sentTo(r.fx)).toEqual(['dad']);

    r = run(s, T0 + 22 * MIN);
    expect(w.level).toBe(1);
    expect(sentTo(r.fx)).toEqual(['dad']);
    expect(overall(Object.values(s.watches))).toBe('alarm');

    r = run(s, T0 + 24 * MIN);
    expect(w.level).toBe(2);
    expect(sentTo(r.fx)).toEqual(['dad', 'mom']); // emergency contact not yet

    r = run(s, T0 + 27 * MIN);
    expect(w.level).toBe(3);
    expect(sentTo(r.fx)).toEqual(['dad', 'mom', 'nb']);

    // keeps nagging until a human answers
    r = run(s, T0 + 28 * MIN);
    expect(r.fx.notices.length).toBe(1);

    // the other parent checks and confirms
    const fx = newFx();
    resolve(s, fx, T0 + 29 * MIN, 'mom', w.id, { noa: { to: 'me' } });
    expect(w.phase).toBe('done');
    expect(s.children.noa.state).toMatchObject({ status: 'with', memberId: 'mom' });
    expect(fx.notices.some((n) => n.level === 'ok' && n.to.includes('nb'))).toBe(true);
    expect(overall(Object.values(s.watches))).toBe('ok');
  });

  it('detects the stop from GPS and alarms when the driver walks away', () => {
    const s = family();
    const w = startDrive(s, newFx(), T0, 'dad', { childIds: ['noa', 'ben'] });
    let t = T0;
    for (let i = 0; i < 10; i++) { t += 5 * SEC; onMemberLocation(s, newFx(), t, 'dad', pos(north(HOME, i * 60), t, 12)); }
    expect(w.everMoved).toBe(true);
    const parked = north(HOME, 600);
    t += 5 * SEC; onMemberLocation(s, newFx(), t, 'dad', pos(parked, t, 0));
    const stopAt = t;
    expect(run(s, stopAt + 60 * SEC).fx.notices).toHaveLength(0); // could be a traffic light
    const r = run(s, stopAt + 120 * SEC);
    expect(w.phase).toBe('ask');
    expect(w.reason).toBe('stopped');
    expect(sentTo(r.fx)).toEqual(['dad']);

    // walks 60 m from the car without confirming -> immediate alarm
    t = stopAt + 130 * SEC;
    const fx = newFx();
    onMemberLocation(s, fx, t, 'dad', pos(north(parked, 60), t, 1.2));
    expect(w.level).toBe(1);
    expect(w.walkedAway).toBe(true);
    expect(fx.notices[0].level).toBe('alarm');

    // must answer for every child
    expect(() => resolve(s, newFx(), t, 'dad', w.id, { noa: { to: 'me' } })).toThrow(UserError);
    resolve(s, newFx(), t, 'dad', w.id, { noa: { to: 'place', placeId: 'gan' }, ben: { to: 'me' } });
    expect(s.children.noa.state).toMatchObject({ status: 'place', placeId: 'gan' });
    expect(s.children.ben.state).toMatchObject({ status: 'with', memberId: 'dad' });
  });

  it('a red light is not an alarm: driving on resumes the watch', () => {
    const s = family();
    const w = startDrive(s, newFx(), T0, 'dad', { childIds: ['noa'] });
    let t = T0;
    for (let i = 0; i < 4; i++) { t += 5 * SEC; onMemberLocation(s, newFx(), t, 'dad', pos(north(HOME, i * 60), t, 12)); }
    t += 5 * SEC; onMemberLocation(s, newFx(), t, 'dad', pos(north(HOME, 240), t, 0));
    run(s, t + 121 * SEC);
    expect(w.phase).toBe('ask');
    t += 125 * SEC; onMemberLocation(s, newFx(), t, 'dad', pos(north(HOME, 300), t, 10));
    t += 5 * SEC; onMemberLocation(s, newFx(), t, 'dad', pos(north(HOME, 360), t, 10));
    expect(w.phase).toBe('active');
  });

  it('asks on arrival at the destination geofence and on lost contact', () => {
    const s = family();
    const w = startDrive(s, newFx(), T0, 'dad', { childIds: ['noa'], placeId: 'gan' });
    expect(w.etaAt).toBeGreaterThan(T0);
    let t = T0 + 5 * SEC; onMemberLocation(s, newFx(), t, 'dad', pos(north(GAN, 400), t, 10));
    t += 5 * SEC; onMemberLocation(s, newFx(), t, 'dad', pos(GAN, t, 0));
    t += 25 * SEC; onMemberLocation(s, newFx(), t, 'dad', pos(GAN, t, 0));
    expect(w.phase).toBe('ask');
    expect(w.reason).toBe('arrived');

    const s2 = family();
    const w2 = startDrive(s2, newFx(), T0, 'dad', { childIds: ['noa'] }); // open-ended drive
    onMemberLocation(s2, newFx(), T0 + 10 * SEC, 'dad', pos(HOME, T0 + 10 * SEC, 10));
    run(s2, T0 + 3 * MIN);
    expect(w2.phase).toBe('active');
    run(s2, T0 + 10 * SEC + 4 * MIN);
    expect(w2.reason).toBe('lost');
  });

  it('"still driving" restarts the clock, "we arrived" asks at once', () => {
    const s = family();
    const w = startDrive(s, newFx(), T0, 'dad', { childIds: ['noa'], etaMin: 10 });
    run(s, T0 + 10 * MIN);
    keepGoing(s, newFx(), T0 + 10 * MIN, 'dad', w.id, 10);
    expect(w.phase).toBe('active');
    run(s, T0 + 19 * MIN);
    expect(w.phase).toBe('active');
    park(s, newFx(), T0 + 19 * MIN, 'dad', w.id);
    expect(w.phase).toBe('ask');
    expect(w.reason).toBe('manual');
  });
});

suite('morning check — the child never reached the kindergarten', () => {
  const withRoutine = () => {
    const s = family();
    s.children.noa.routine = { enabled: true, placeId: 'gan', days: [0, 1, 2, 3, 4], arriveBy: '08:30', pickupBy: '16:00' };
    return s;
  };
  const at = (h: number, m: number) => Date.UTC(2026, 11, 6, h - 2, m, 0);

  it('alerts both parents when nobody confirmed arrival', () => {
    const s = withRoutine();
    let r = run(s, at(7, 0));
    expect(r.next).toBe(at(8, 30));
    r = run(s, at(8, 30));
    const w = Object.values(s.watches)[0];
    expect(w.kind).toBe('arrival');
    expect(sentTo(r.fx)).toEqual(['dad', 'mom']);
    run(s, at(8, 35));
    expect(w.level).toBe(1);
    run(s, at(8, 40));
    expect(w.level).toBe(2);
    resolve(s, newFx(), at(8, 41), 'dad', w.id, { noa: { to: 'place', placeId: 'gan' } });
    expect(s.children.noa.chk?.arrival).toBe('ok');
    expect(run(s, at(8, 42)).fx.notices).toHaveLength(0);
  });

  it('stays quiet when the drop-off was confirmed, then checks pickup', () => {
    const s = withRoutine();
    const w = startDrive(s, newFx(), at(7, 50), 'dad', { childIds: ['noa'], placeId: 'gan', etaMin: 15 });
    resolve(s, newFx(), at(8, 5), 'dad', w.id, { noa: { to: 'place', placeId: 'gan' } });
    expect(run(s, at(8, 30)).fx.notices).toHaveLength(0);
    expect(Object.values(s.watches).filter((x) => x.phase !== 'done')).toHaveLength(0);

    const r = run(s, at(16, 0));
    const pick = Object.values(s.watches).find((x) => x.kind === 'pickup')!;
    expect(pick.phase).toBe('ask');
    expect(sentTo(r.fx)).toEqual(['dad', 'mom']);
    keepGoing(s, newFx(), at(16, 1), 'mom', pick.id, 15);
    expect(run(s, at(16, 10)).fx.notices).toHaveLength(0);
    run(s, at(16, 16));
    expect(pick.phase).toBe('ask');
    resolve(s, newFx(), at(16, 20), 'mom', pick.id, { noa: { to: 'me' } });
    expect(s.children.noa.state).toMatchObject({ status: 'with', memberId: 'mom' });
  });

  it('"staying home today" silences the whole day, weekends are skipped', () => {
    const s = withRoutine();
    run(s, at(8, 30));
    const w = Object.values(s.watches)[0];
    resolve(s, newFx(), at(8, 31), 'mom', w.id, { noa: { to: 'home' } });
    expect(s.children.noa.skipDate).toBe('2026-12-06');
    expect(run(s, at(16, 0)).fx.notices).toHaveLength(0);

    const s2 = withRoutine();
    const saturday = Date.UTC(2026, 11, 5, 7, 0, 0);
    expect(run(s2, saturday).fx.notices).toHaveLength(0);
    expect(Object.keys(s2.watches)).toHaveLength(0);
  });

  it('waits while the child is still on the road, asks once the drive ends elsewhere', () => {
    const s = withRoutine();
    const w = startDrive(s, newFx(), at(8, 20), 'dad', { childIds: ['noa'], etaMin: 30 });
    expect(run(s, at(8, 30)).fx.notices).toHaveLength(0);
    resolve(s, newFx(), at(8, 40), 'dad', w.id, { noa: { to: 'me' } });
    expect(run(s, at(8, 45)).fx.notices).toHaveLength(0); // grace to walk in
    const r = run(s, at(8, 51));
    expect(Object.values(s.watches).some((x) => x.kind === 'arrival' && x.phase === 'ask')).toBe(true);
    expect(sentTo(r.fx)).toEqual(['dad', 'mom']);
  });

  it('staff link: check-in reassures, "not here" alarms immediately', () => {
    const s = withRoutine();
    let fx = newFx();
    staffMark(s, fx, at(8, 0), 'gan', 'noa', 'in');
    expect(fx.notices[0].level).toBe('ok');
    expect(run(s, at(8, 30)).fx.notices).toHaveLength(0);

    const s2 = withRoutine();
    fx = newFx();
    staffMark(s2, fx, at(8, 10), 'gan', 'noa', 'absent');
    const w = Object.values(s2.watches)[0];
    expect(w.level).toBe(1);
    expect(fx.notices[0].level).toBe('alarm');
    expect(() => staffMark(s2, newFx(), at(8, 10), 'gan', 'ben', 'in')).toThrow(UserError);
  });
});

suite('outing, handoff, SOS', () => {
  it('alarms when a child with a device drifts away and clears when back', () => {
    const s = family();
    s.children.noa.device = { key: 'k', pairedAt: T0 };
    const w = startOuting(s, newFx(), T0, 'mom', { childIds: ['noa'] });
    let t = T0 + 5 * SEC;
    onMemberLocation(s, newFx(), t, 'mom', pos(HOME, t));
    onChildLocation(s, newFx(), t, 'noa', pos(north(HOME, 20), t));
    expect(w.farSince).toBeUndefined();
    t += 10 * SEC;
    onChildLocation(s, newFx(), t, 'noa', pos(north(HOME, 140), t));
    expect(w.farSince).toBe(t);
    expect(run(s, t + 10 * SEC).fx.notices).toHaveLength(0);
    const r = run(s, t + 21 * SEC);
    expect(w.phase).toBe('ask');
    expect(w.level).toBe(1);
    expect(sentTo(r.fx)).toEqual(['mom']);
    t += 30 * SEC;
    onMemberLocation(s, newFx(), t, 'mom', pos(HOME, t));
    onChildLocation(s, newFx(), t, 'noa', pos(north(HOME, 10), t));
    const back = run(s, t);
    expect(w.phase).toBe('active');
    expect(back.fx.notices[0].level).toBe('ok');
  });

  it('asks when the adult leaves the playground and on head-count timers', () => {
    const s = family();
    const w = startOuting(s, newFx(), T0, 'mom', { childIds: ['noa', 'ben'], checkEveryMin: 15 });
    onMemberLocation(s, newFx(), T0 + SEC, 'mom', pos(HOME, T0 + SEC));
    run(s, T0 + 15 * MIN);
    expect(w.reason).toBe('headcount');
    keepGoing(s, newFx(), T0 + 15 * MIN, 'mom', w.id);
    expect(w.checkAt).toBe(T0 + 30 * MIN);
    const t = T0 + 20 * MIN;
    onMemberLocation(s, newFx(), t, 'mom', pos(north(HOME, 400), t, 1.3));
    expect(w.reason).toBe('left');
    resolve(s, newFx(), t, 'mom', w.id, { noa: { to: 'me' }, ben: { to: 'me' } });
    expect(overall(Object.values(s.watches))).toBe('ok');
  });

  it('handoff stays with the giver until the receiver accepts', () => {
    const s = family();
    s.children.noa.state = { status: 'with', memberId: 'dad', since: T0 };
    const fx = newFx();
    const w = startHandoff(s, fx, T0, 'dad', { childIds: ['noa'], toMemberId: 'mom' });
    expect(sentTo(fx)).toEqual(['mom']);
    expect(s.children.noa.state.memberId).toBe('dad');
    expect(() => resolve(s, newFx(), T0, 'dad', w.id, {})).toThrow(UserError);
    const r = run(s, T0 + 3 * MIN);
    expect(sentTo(r.fx)).toEqual(['dad', 'mom']);
    resolve(s, newFx(), T0 + 4 * MIN, 'mom', w.id);
    expect(s.children.noa.state).toMatchObject({ status: 'with', memberId: 'mom' });
  });

  it('SOS reaches the family at once and emergency contacts after 5 minutes', () => {
    const s = family();
    const fx = newFx();
    const w = sos(s, fx, T0, { kind: 'child', id: 'noa' });
    expect(sentTo(fx)).toEqual(['dad', 'mom']);
    expect(sos(s, newFx(), T0 + SEC, { kind: 'child', id: 'noa' }).id).toBe(w.id);
    expect(sentTo(run(s, T0 + 5 * MIN).fx)).toEqual(['dad', 'mom', 'nb']);
    resolve(s, newFx(), T0 + 6 * MIN, 'dad', w.id);
    expect(w.phase).toBe('done');
  });

  it('a child has one responsible adult: a new drive takes over the old watch', () => {
    const s = family();
    const a = startOuting(s, newFx(), T0, 'mom', { childIds: ['noa', 'ben'] });
    const b = startDrive(s, newFx(), T0 + MIN, 'dad', { childIds: ['noa'], etaMin: 10 });
    expect(a.childIds).toEqual(['ben']);
    expect(b.childIds).toEqual(['noa']);
    startDrive(s, newFx(), T0 + 2 * MIN, 'dad', { childIds: ['ben', 'noa'], etaMin: 10 });
    expect(a.phase).toBe('done');
    expect(b.phase).toBe('done');
  });

  it('child device geofences update status and the morning check', () => {
    const s = family();
    s.children.ben.device = { key: 'k', pairedAt: T0 };
    s.children.ben.routine = { enabled: true, placeId: 'gan', days: [0], arriveBy: '08:30', pickupBy: '16:00' };
    s.children.ben.state = { status: 'unknown', since: T0 };
    const fx = newFx();
    onChildLocation(s, fx, T0 + MIN, 'ben', pos(GAN, T0 + MIN));
    expect(s.children.ben.state).toMatchObject({ status: 'place', placeId: 'gan' });
    expect(s.children.ben.chk?.arrival).toBe('ok');
    const out = newFx();
    onChildLocation(s, out, T0 + 2 * MIN, 'ben', pos(north(GAN, 300), T0 + 2 * MIN));
    expect(s.children.ben.state.status).toBe('unknown');
    expect(out.notices[0].title).toContain('יצא/ה');
  });
});
