import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectionRange, buildBulkChanges, bulkVideoUpdate } from '../dashboard.mjs';

const now = Date.parse('2027-01-02T00:00:00Z');
const scheduled = { id: 'one', key: 'video:one', title: 'First', description: 'Existing\ntext', at: '2027-01-09T16:00:00Z', editable: true, scheduleEditable: true };
const published = { id: 'two', key: 'video:two', title: 'Second', description: '', at: '2026-12-29T16:00:00Z', editable: true, scheduleEditable: false };
const latest = { id:'one', snippet: { channelId:'channel', title:'First', description:'Existing\ntext', categoryId:'20', tags:['game'], defaultLanguage:'en', defaultAudioLanguage:'en' }, status:{privacyStatus:'private', publishAt:scheduled.at, embeddable:true, publicStatsViewable:true, license:'youtube', selfDeclaredMadeForKids:false} };

test('range selection handles forward and reverse Shift-click', () => {
  const rows = ['a','b','c','d'].map(key => ({key}));
  assert.deepEqual(selectionRange(rows,'a','c',true).map(x=>x.key), ['a','b','c']);
  assert.deepEqual(selectionRange(rows,'d','b',true).map(x=>x.key), ['b','c','d']);
  assert.deepEqual(selectionRange(rows,'a','c',false).map(x=>x.key), ['c']);
});
test('range uses visible rows only and resets missing anchor', () => {
  const visible = [{key:'a'},{key:'c'},{key:'e'}];
  assert.deepEqual(selectionRange(visible,'a','e',true).map(x=>x.key), ['a','c','e']);
  assert.deepEqual(selectionRange(visible,'hidden','e',true), [visible[2]]);
  assert.deepEqual(selectionRange(visible,'a','hidden',true), []);
});
test('title and description append exactly; schedule only on applicable videos', () => {
  const {changes,skippedSchedule} = buildBulkChanges([scheduled,published], {titleAppend:' | RE9', descriptionAppend:'\nMore', days:-1}, now);
  assert.equal(skippedSchedule,1);
  assert.deepEqual(changes[0].patch, {title:'First | RE9',description:'Existing\ntext\nMore',release:'2027-01-08T16:00:00.000Z'});
  assert.deepEqual(changes[1].patch, {title:'Second | RE9',description:'\nMore'});
});
test('metadata-only edits do not validate or change an old schedule', () => {
  const {changes,skippedSchedule} = buildBulkChanges([published], {titleAppend:'!',days:0},now);
  assert.equal(skippedSchedule,0);
  assert.deepEqual(changes[0].patch,{title:'Second!'});
});
test('schedule-only non-applicable videos are skipped rather than modified', () => {
  const {changes,skippedSchedule} = buildBulkChanges([published], {days:1},now);
  assert.equal(changes.length,0);assert.equal(skippedSchedule,1);
});
test('reject oversized metadata before any writes', () => {
  assert.throws(()=>buildBulkChanges([scheduled],{titleAppend:'x'.repeat(100)},now),/resulting title/);
  assert.throws(()=>buildBulkChanges([scheduled],{descriptionAppend:'汉'.repeat(1700)},now),/5,000 bytes/);
  assert.throws(()=>buildBulkChanges([published],{descriptionAppend:'<abc>'},now),/angle brackets/);
  assert.throws(()=>buildBulkChanges([scheduled],{days:-30},now),/future/);
});
test('no-op edit sends no changes', () => {
  assert.deepEqual(buildBulkChanges([scheduled],{},now),{changes:[],skippedSchedule:0});
});
test('metadata PUT preserves current category, tags, languages, and unrelated description', () => {
  const item = buildBulkChanges([scheduled], {titleAppend:'!'},now).changes[0];
  const current = {...latest,snippet:{...latest.snippet,description:'new unrelated text'}};
  const body = bulkVideoUpdate(item,current,'channel');
  assert.deepEqual(body,{id:'one',snippet:{title:'First!',description:'new unrelated text',categoryId:'20',tags:['game'],defaultLanguage:'en',defaultAudioLanguage:'en'}});
});
test('schedule-only PUT preserves status and does not send snippet', () => {
  const item = buildBulkChanges([scheduled], {days:1},now).changes[0];
  assert.deepEqual(bulkVideoUpdate(item,latest,'channel'), {id:'one',status:{...latest.status,publishAt:'2027-01-10T16:00:00.000Z'}});
});
test('reject stale title, stale schedule and wrong ownership', () => {
  const item = buildBulkChanges([scheduled],{titleAppend:'!',days:1},now).changes[0];
  assert.throws(()=>bulkVideoUpdate(item,{...latest,snippet:{...latest.snippet,title:'changed'}},'channel'),/changed/);
  assert.throws(()=>bulkVideoUpdate(item,{...latest,status:{...latest.status,publishAt:'2027-01-12T16:00:00Z'}},'channel'),/Schedule changed/);
  assert.throws(()=>bulkVideoUpdate(item,latest,'other'),/ownership/);
});
test('combined edit emits exactly snippet and status patches, preserving settings', () => {
  const item = buildBulkChanges([scheduled],{titleAppend:'!',descriptionAppend:'\ninfo',days:1},now).changes[0];
  const body=bulkVideoUpdate(item,latest,'channel');
  assert.equal(body.snippet.title,'First!');
  assert.equal(body.snippet.description,'Existing\ntext\ninfo');
  assert.equal(body.status.publishAt,'2027-01-10T16:00:00.000Z');
  assert.equal(body.status.privacyStatus,'private');
  assert.equal(body.status.selfDeclaredMadeForKids,false);
});

test('selected but locked items are never included in the generated edit plan', () => {
  const blocked = {...scheduled, key: 'locked', editable: false};
  const result = buildBulkChanges([scheduled, blocked], {titleAppend:'!', days:1}, now);
  assert.deepEqual(result.changes.map(item => item.key), [scheduled.key]);
});
