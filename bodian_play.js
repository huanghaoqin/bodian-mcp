#!/usr/bin/env node
'use strict';

// 一键播放：搜歌 -> 智能选歌 -> 拿完整版直链 -> 推流到小爱音箱
// 用法: node bodian_play.js "<搜索关键词>" [quality]
//   quality: standard | high | lossless | hires（默认 high）
// 中文参数由 shell 包装层 bodian_play 负责编码转换，这里收到的应是合法 UTF-8。

const { execFileSync } = require('node:child_process');

const DATA_DIR = '/root/.bodian-mcp';
const LIB = '/root/bodian-mcp/node_modules/bodian-music-api';
const PUSH = '/usr/local/bin/dlna_push.py';
const PYTHON = '/opt/homeassistant/bin/python';

async function main() {
  const args = process.argv.slice(2);
  if (!args.length || !args[0].trim()) {
    console.error('用法: bodian_play.js "<搜索关键词>" [quality]');
    process.exit(1);
  }
  const query = args[0].trim();
  const quality = ['standard', 'high', 'lossless', 'hires'].includes(args[1]) ? args[1] : 'high';

  const { createBodianApi } = require(LIB);
  const sess = require('/root/bodian-mcp/src/session');
  const api = createBodianApi({
    deviceId: sess.loadOrCreateDeviceId(DATA_DIR),
    sessions: sess.createFileSessionStore(DATA_DIR),
  });

  // 1. 搜索
  const sr = await api.request('search', { query, limit: 20 });
  if (!sr.ok || !sr.data || !sr.data.resultList || !sr.data.resultList.length) {
    console.error('搜索失败或无结果:', sr.ok ? '无结果' : JSON.stringify(sr.error));
    process.exit(2);
  }
  const list = sr.data.resultList;

  // 2. 智能选歌：排除翻唱/伴奏/DJ/串烧/Live 等，优先原唱、歌名完全匹配
  const bad = /伴奏|纯音乐|dj|串烧|live|翻唱|remix|抒情|钢琴版|节拍|inst\b|cover/i;
  const clean = list.filter(x => !bad.test(x.name || '') && !bad.test(x.songName || ''));
  const candidates = clean.length ? clean : list;
  const q = query.replace(/\s+/g, '');
  const score = (x) => {
    const nm = (x.name || x.songName || '').replace(/\s+/g, '');
    let s = 0;
    if (nm === q) s += 100;                       // 歌名完全等于关键词
    else if (q.includes(nm) || nm.includes(q)) s += 50;
    if (x.isOriginal === 1) s += 20;              // 原唱
    return s;
  };
  candidates.sort((a, b) => score(b) - score(a));
  const song = candidates[0];
  const id = String(song.id);
  const title = `${song.artist || ''} - ${song.name || song.songName || ''}`.replace(/^\s*-\s*/, '');

  // 3. 拿直链
  const ar = await api.request('audio', { id, quality });
  if (!ar.ok || !ar.data || !ar.data.url) {
    console.error('获取直链失败:', ar.ok ? '无 url' : JSON.stringify(ar.error));
    process.exit(3);
  }
  const url = ar.data.url;

  // 4. 推流到小爱音箱
  let pushOut;
  try {
    pushOut = execFileSync(PYTHON, [PUSH, url, title], { encoding: 'utf8', timeout: 90000 });
  } catch (e) {
    console.error('推流失败:', e.message, '\nstdout:', e.stdout, '\nstderr:', e.stderr);
    process.exit(4);
  }

  console.log(JSON.stringify({
    ok: true,
    query,
    selected: { id, title, album: song.album, duration: song.duration },
    quality: ar.data.quality,
    push: pushOut.trim(),
  }, null, 2));
}

main().catch(e => { console.error('未预期错误:', e); process.exit(1); });
