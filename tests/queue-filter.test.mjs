import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { matchesQueueFilter } from '../queue.mjs';

const clips = [
  {key:'ready', path:'folder/first.mp4', title:'First clip'},
  {key:'review', path:'folder/second.mp4', title:'Second clip', review:'uncertain', finalSent:true},
  {key:'error', path:'folder/third.mp4', title:'Third clip', note:'Upload failed'},
  {key:'uploaded', path:'archive/fourth.mp4', title:'Fourth clip', videoId:'uploaded'},
  {key:'unverified', path:'archive/fifth.mp4', title:'Fifth clip', videoId:'unverified', review:'missing'},
];
const matched = (status, search) => clips.filter(clip=>matchesQueueFilter(clip,status,search)).map(clip=>clip.key);

test('Pending is the default and includes drafts requiring attention', () => {
  assert.deepEqual(matched(), ['ready','review','error']);
  assert.deepEqual(matched('pending'), ['ready','review','error']);
});
test('Uploaded includes saved upload IDs even while verification is pending', () => {
  assert.deepEqual(matched('uploaded'), ['uploaded','unverified']);
});
test('All includes every queue entry and search combines with status', () => {
  assert.deepEqual(matched('all'), clips.map(clip=>clip.key));
  assert.deepEqual(matched('pending','SECOND folder'), ['review']);
  assert.deepEqual(matched('uploaded','folder'), []);
});
test('Status dropdown has exactly the requested options, Pending preselected', () => {
  const html = readFileSync(new URL('../index.html',import.meta.url),'utf8');
  const select = html.match(/<select id="queueFilter"[^>]*>(.*?)<\/select>/s)[1];
  assert.deepEqual([...select.matchAll(/<option value="([^"]+)"([^>]*)>([^<]+)<\/option>/g)].map(m=>m.slice(1)),
    [['pending',' selected','Pending'],['uploaded','','Uploaded'],['all','','All']]);
});
