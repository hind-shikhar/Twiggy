import { describe, expect, it } from 'vitest';
import {
  allClosedNotice,
  CITY_CENTROIDS,
  deliveryEta,
  haversineKm,
  HANDOVER_MINUTES,
  isOpenNow,
  istMinutesOfDay,
  travelMinutes,
} from './geo.js';

/** Builds an instant at a given IST wall-clock time. */
function istAt(hour: number, minute = 0): Date {
  return new Date(Date.UTC(2026, 11, 21, hour, minute) - 5.5 * 3600_000);
}

describe('haversineKm', () => {
  it('is zero for the same point', () => {
    expect(haversineKm({ lat: 12.97, lng: 77.59 }, { lat: 12.97, lng: 77.59 })).toBe(0);
  });

  it('matches the known Bengaluru to Mumbai distance within a percent', () => {
    const km = haversineKm(CITY_CENTROIDS.Bengaluru, CITY_CENTROIDS.Mumbai);
    expect(km).toBeGreaterThan(830);
    expect(km).toBeLessThan(850);
  });

  it('is symmetric', () => {
    const a = { lat: 19.07, lng: 72.87 };
    const b = { lat: 28.61, lng: 77.2 };
    expect(haversineKm(a, b)).toBe(haversineKm(b, a));
  });
});

describe('delivery ETA', () => {
  it('is prep time plus travel time plus handover', () => {
    // 20 km/h default, so 5 km is 15 minutes of riding.
    expect(travelMinutes(5)).toBe(15);
    expect(deliveryEta(20, 5)).toBe(20 + 15 + HANDOVER_MINUTES);
  });

  it('grows with distance and with prep time', () => {
    expect(deliveryEta(10, 2)).toBeLessThan(deliveryEta(10, 8));
    expect(deliveryEta(10, 5)).toBeLessThan(deliveryEta(30, 5));
  });

  it('never returns less than the kitchen needs', () => {
    expect(deliveryEta(25, 0)).toBeGreaterThanOrEqual(25);
  });
});

describe('isOpenNow', () => {
  it('respects a normal daytime window', () => {
    expect(isOpenNow('10:00-23:00', true, istAt(14))).toBe(true);
    expect(isOpenNow('10:00-23:00', true, istAt(9, 59))).toBe(false);
    expect(isOpenNow('10:00-23:00', true, istAt(23, 1))).toBe(false);
  });

  it('handles a window that wraps past midnight', () => {
    expect(isOpenNow('18:00-02:00', true, istAt(20))).toBe(true);
    expect(isOpenNow('18:00-02:00', true, istAt(1))).toBe(true);
    expect(isOpenNow('18:00-02:00', true, istAt(3))).toBe(false);
    expect(isOpenNow('18:00-02:00', true, istAt(12))).toBe(false);
  });

  it('treats is_open false as a hard shutter whatever the clock says', () => {
    expect(isOpenNow('10:00-23:00', false, istAt(14))).toBe(false);
  });

  it('does not invent a closure when the hours cannot be parsed', () => {
    expect(isOpenNow('all day', true, istAt(3))).toBe(true);
  });

  it('is exclusive at the closing minute and inclusive at the opening one', () => {
    expect(isOpenNow('10:00-23:00', true, istAt(10, 0))).toBe(true);
    expect(isOpenNow('10:00-23:00', true, istAt(23, 0))).toBe(false);
  });
});

describe('istMinutesOfDay', () => {
  it('converts a UTC instant to IST minutes', () => {
    expect(istMinutesOfDay(istAt(0, 0))).toBe(0);
    expect(istMinutesOfDay(istAt(13, 30))).toBe(13 * 60 + 30);
  });
});

describe('allClosedNotice', () => {
  const day = { openHours: '10:00-23:00', isOpen: true };
  const night = { openHours: '18:00-02:00', isOpen: true };

  it('says when the city opens if nothing is serving', () => {
    expect(allClosedNotice('Bengaluru', [day], istAt(8))).toContain('open at 10:00 IST');
    expect(allClosedNotice('Bengaluru', [day], istAt(23, 30))).toContain('open at 10:00 IST');
    expect(allClosedNotice('Mumbai', [day, night], istAt(9))).toContain('open at 10:00 IST');
  });

  it('stays quiet while anything is serving', () => {
    expect(allClosedNotice('Bengaluru', [day], istAt(12))).toBeNull();
    expect(allClosedNotice('Mumbai', [day, night], istAt(1))).toBeNull();
  });
});
