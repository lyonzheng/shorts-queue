import { test } from 'node:test';
import assert from 'node:assert/strict';
import { easternClock, easternTimestamp, rescheduledRelease } from '../dashboard.mjs';
const now = Date.parse('2027-01-01T00:00:00Z');
test('Eastern date is not the UTC date for a late evening release', () => {
  assert.equal(easternClock('2027-01-10T01:00:00Z'), '2027-01-09T20:00');
});
test('shift earlier and later while retaining Eastern clock time', () => {
  assert.equal(rescheduledRelease('2027-01-10T01:00:00Z', -1, '', now), '2027-01-09T01:00:00.000Z');
  assert.equal(rescheduledRelease('2027-01-10T01:00:00Z', 1, '11:00', now), '2027-01-10T16:00:00.000Z');
});
test('calendar day shifts preserve the clock over DST', () => {
  assert.equal(rescheduledRelease('2027-03-13T16:00:00Z', 1, '', now), '2027-03-14T15:00:00.000Z');
  assert.equal(rescheduledRelease('2027-11-06T15:00:00Z', 1, '', now), '2027-11-07T16:00:00.000Z');
});
test('nonexistent spring hour and past dates are rejected', () => {
  assert.throws(() => rescheduledRelease('2027-03-13T07:30:00Z', 1, '', now), /future/);
  assert.throws(() => rescheduledRelease('2027-01-01T17:00:00Z', -1, '', now), /future/);
});
test('unchanged second occurrence of ambiguous fall hour keeps instant', () => {
  assert.equal(easternTimestamp('2027-11-07T01:30'), Date.parse('2027-11-07T05:30:00Z'));
  assert.equal(rescheduledRelease('2027-11-07T06:30:00Z', 0, '', now), '2027-11-07T06:30:00.000Z');
});
