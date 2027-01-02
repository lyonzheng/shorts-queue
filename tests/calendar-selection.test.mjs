import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calendarSelection } from '../dashboard.mjs';

const items = [
  {key:'first', at:'2027-01-01T16:00:00Z'},
  {key:'second', at:'2027-01-09T16:00:00Z'},
  {key:'third', at:'2027-01-23T16:00:00Z'},
  {key:'last-week-a', at:'2027-01-25T16:00:00Z'},
  {key:'last-week-b', at:'2027-01-25T17:00:00Z'},
  {key:'last', at:'2027-01-30T16:00:00Z'},
];
const keys = result => result.items.map(item=>item.key);
test('Shift-click reaches final row and includes the last populated item', () => {
  const start = calendarSelection(items, null, {key:'first'}, false, true);
  const range = calendarSelection(items, start.anchor, {key:'last'}, true, true);
  assert.deepEqual(keys(range),items.map(item=>item.key));
  assert.equal(range.checked,true);
});
test('whole-date and individual item endpoints share the same anchor', () => {
  const start = calendarSelection(items, null, {key:'second'}, false, true);
  const range = calendarSelection(items, start.anchor, {day:'2027-01-25'}, true, true);
  assert.deepEqual(keys(range),['second','third','last-week-a','last-week-b']);
  const reverse = calendarSelection(items,{day:'2027-01-25'},{key:'second'},true,true);
  assert.deepEqual(keys(reverse),keys(range));
});
test('Shift-click on an empty final calendar date includes every preceding release', () => {
  const range = calendarSelection(items,{key:'third'},{day:'2027-01-31'},true,true);
  assert.deepEqual(keys(range),['third','last-week-a','last-week-b','last']);
});
test('reverse range reaches first release from an empty final date', () => {
  assert.deepEqual(keys(calendarSelection(items,{day:'2027-01-31'},{key:'first'},true,true)),items.map(item=>item.key));
});
test('already checked last endpoint cannot deselect the range on Shift-click', () => {
  const range = calendarSelection(items,{key:'second'},{key:'last'},true,false);
  assert.equal(range.checked,true);
  assert.deepEqual(keys(range),items.slice(1).map(item=>item.key));
});
test('normal clicks still toggle only the clicked item or date and reset the anchor', () => {
  const item = calendarSelection(items,{key:'first'},{key:'last'},false,false);
  assert.deepEqual(keys(item),['last']);assert.equal(item.checked,false);assert.deepEqual(item.anchor,{key:'last'});
  const day = calendarSelection(items,{key:'first'},{day:'2027-01-25'},false,false);
  assert.deepEqual(keys(day),['last-week-a','last-week-b']);assert.equal(day.checked,false);
});
test('Eastern day matching includes midnight UTC spillover, not the next local date', () => {
  const releases=[{key:'night',at:'2027-02-01T01:00:00Z'}];
  assert.deepEqual(keys(calendarSelection(releases,null,{day:'2027-01-31'},false,true)),['night']);
});
test('missing anchor falls back safely and empty calendar returns empty selection', () => {
  assert.deepEqual(keys(calendarSelection(items,{key:'missing'},{key:'last'},true,true)),['last']);
  assert.deepEqual(keys(calendarSelection([],null,{day:'2027-01-31'},true,true)),[]);
});
