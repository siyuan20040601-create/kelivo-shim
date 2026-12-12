import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { WhereStore, validateCard, renderWhere } from '../where-store.js';
import { fetchWhereWeather, coarseLocation } from '../where-weather.js';
import { whereRpc, whereMcpConfig, mountWhereMcp } from '../where-mcp.js';
import express from 'express';
const setup = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'where-test-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, store: new WhereStore({ file: path.join(dir, 'private/recent.json'), now: () => Date.parse('2026-12-12T11:42:00Z') }) };
};
test('confirmation writes two cards atomically; duplicate IDs stay consumed after eviction and restart; coordinates never persist', t => {
  const { store } = setup(t), first = randomUUID();
  assert.deepEqual(store.recent(), []);
  store.save(first, { location_label: '图书馆附近', nickname: '靠窗那桌', battery_percent: 0, mood: '松了一口气', latitude: 10.77321, token: 'never-save' });
  store.save(randomUUID(), { location_label: '第二个地点' });
  store.save(randomUUID(), { location_label: '第三个地点' });
  assert.deepEqual(store.recent().map(c => c.location_label), ['第三个地点', '第二个地点']);
  const reopened = new WhereStore({ file: store.file });
  assert.equal(reopened.save(first, { location_label: '旧按钮重复点' }).duplicate, true);
  const bytes = fs.readFileSync(store.file, 'utf8');
  assert.ok(!bytes.includes('靠窗那桌')); assert.ok(!bytes.includes('10.77321')); assert.ok(!bytes.includes('never-save'));
  assert.equal(fs.statSync(store.file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(store.file)).mode & 0o777, 0o700);
  assert.throws(() => store.save(randomUUID(), {}), /地点/);
  fs.writeFileSync(store.file, '{broken'); assert.throws(() => store.recent(), /无法读取/);
});
test('optional fields, zero battery, nickname priority and historical local date are preserved', t => {
  const { store } = setup(t);
  for (const battery_percent of [-1, 101, 1.5, '70', NaN]) assert.throws(() => validateCard({ nickname: '家', battery_percent }));
  const { record } = store.save(randomUUID(), { nickname: '<家>', battery_percent: 0 },
    { temperature_c: 16.2, apparent_temperature_c: 14.1, code: 61, description: '有小雨', weather_at: '2026-12-12T11:30:00Z' });
  const rendered = renderWhere(record, { timeZone: 'Asia/Ho_Chi_Minh' });
  assert.match(rendered, /18:42/); assert.match(rendered, /<家>/); assert.match(rendered, /电量 0%/); assert.match(rendered, /16°C/);
  assert.ok(!rendered.includes('状态：'));
  const rpc = whereRpc({ id: 1, method: 'tools/call', params: { name: 'where_is_anan', arguments: {} } }, { store, timeZone: 'Asia/Ho_Chi_Minh', now: () => Date.parse('2026-12-13T11:42:00Z') });
  const content = JSON.parse(rpc.result.content[0].text);
  assert.equal(content.records[0].age_minutes, 1440); assert.match(content.records[0].reported_local, /12\/12/);
  assert.equal(content.records[0].report_id, undefined);
  assert.equal(whereRpc({ method: 'notifications/initialized' }, { store }), null);
  assert.ok(whereRpc({ id: 2, method: 'tools/call', params: { name: 'write' } }, { store }).error);
});
test('weather sends rounded coordinates, keeps weather time, and all provider failures omit weather', async () => {
  let url;
  const value = await fetchWhereWeather({ latitude: 10.77321, longitude: 106.69876 }, { fetchImpl: async u => {
    url = u; return Response.json({ current: { temperature_2m: 16, apparent_temperature: 14, weather_code: 61, time: '2026-12-12T11:30' } });
  } });
  assert.equal(url.searchParams.get('latitude'), '10.8'); assert.equal(url.searchParams.get('longitude'), '106.7');
  assert.equal(value.description, '有小雨'); assert.equal(value.weather_at, '2026-12-12T11:30Z');
  for (const fetchImpl of [async () => { throw new Error('timeout'); }, async () => new Response('', { status: 500 }), async () => Response.json({ current: {} })]) {
    assert.equal(await fetchWhereWeather({ latitude: 0, longitude: 0 }, { fetchImpl }), null);
  }
  assert.equal(coarseLocation({ latitude: Infinity, longitude: 0 }), null);
  assert.equal(coarseLocation({ latitude: 91, longitude: 0 }), null);
});
test('MCP exposes only read, keeps existing tools/config private and requires bearer auth even on loopback', async t => {
  const { dir, store } = setup(t), source = path.join(dir, '.mcp.json');
  fs.writeFileSync(source, JSON.stringify({ mcpServers: { memory: { type: 'http', url: 'http://memory.test/mcp' } } }));
  const before = fs.readFileSync(source, 'utf8');
  const target = whereMcpConfig(source, { port: 9000, token: 'read-only-test' });
  assert.equal(fs.readFileSync(source, 'utf8'), before);
  const cfg = JSON.parse(fs.readFileSync(target)); assert.ok(cfg.mcpServers.memory); assert.ok(cfg.mcpServers.where);
  assert.equal(fs.statSync(target).mode & 0o777, 0o600);
  const app = express(); app.use(express.json()); mountWhereMcp(app, { store, token: 'read-only-test' });
  const server = app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  t.after(() => new Promise(r => server.close(r)));
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/mcp/where';
  const body = JSON.stringify({ id: 1, method: 'tools/list' });
  assert.equal((await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body })).status, 403);
  const response = await (await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer read-only-test' }, body })).json();
  assert.deepEqual(response.result.tools.map(t => t.name), ['where_is_anan']);
  assert.equal((await fetch(endpoint)).status, 405);
});
