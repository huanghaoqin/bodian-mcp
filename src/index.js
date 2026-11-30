'use strict';

// 波点音乐 MCP Server
// 传输：Streamable HTTP（默认），也支持 stdio（设置 MCP_TRANSPORT=stdio）
// 目标平台：运行 Debian 的小米 Note 3（aarch64），需 Node.js 24+

const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { createBodianApi } = require('bodian-music-api');

const { loadOrCreateDeviceId, createFileSessionStore } = require('./session');

const DATA_DIR = process.env.BODIAN_DATA_DIR || path.join(os.homedir(), '.bodian-mcp');
const API_KEY = process.env.BODIAN_API_KEY || ''; // 可选：为 HTTP 端点加一层静态密钥鉴权
const PORT = Number(process.env.BODIAN_PORT || 3117);
const HOST = process.env.BODIAN_HOST || '127.0.0.1';
const TRANSPORT = process.env.MCP_TRANSPORT || 'http';

const deviceId = loadOrCreateDeviceId(DATA_DIR);
const sessions = createFileSessionStore(DATA_DIR);
const api = createBodianApi({ deviceId, sessions });

// ---------- 工具定义 ----------
// 每个工具直接映射到库的一个已登记操作，参数用 zod 做白名单校验。
// 库 request() 只接受简单类型（string/number/boolean），最多 20 个字段。

const z = require('zod');
const P = {
  id: z.string().min(1).describe('媒体 ID（歌曲/歌单/专辑/歌手），纯数字字符串'),
  query: z.string().min(1).max(500).describe('搜索关键词'),
  limit: z.number().int().min(1).max(100).optional().describe('每页数量 1-100，默认 50'),
  offset: z.number().int().min(0).optional().describe('分页偏移，默认 0'),
  quality: z.enum(['standard', 'high', 'lossless', 'hires']).optional().describe('音质，默认 high'),
  freeSign: z.string().max(4096).optional().describe('试听/播放上下文签名，通常省略'),
  key: z.string().min(1).describe('扫码登录密钥，来自 bodian_login_qr_key'),
  source: z.number().int().refine(v => [1, 2, 3, 4, 5, 6].includes(v)).optional().describe('歌单来源 1-6，默认 4'),
  moduleId: z.number().int().min(0).max(100).optional().describe('发现页模块 ID 0-100'),
  index: z.number().int().min(0).max(100).optional().describe('AI 歌单索引 0-100'),
  liked: z.boolean().describe('true=收藏红心，false=取消红心'),
  trackIds: z.string().min(1).max(2200).describe('歌曲 ID 列表，英文逗号分隔，最多 100 个'),
};

const TOOLS = [
  // 发现与搜索
  ['bodian_search', '在波点音乐搜索歌曲、歌手、专辑。返回原始 resultList 与 bodianPagination（用 nextOffset 翻页）。', 'search', { query: P.query, limit: P.limit, offset: P.offset }],
  ['bodian_song_detail', '按歌曲 ID 查询歌曲详情。', 'song_detail', { id: P.id }],
  ['bodian_recommendations', '获取首页推荐歌单（无需登录）。', 'recommendations', {}],
  ['bodian_home_module', '获取发现页某个模块的内容，moduleId=1 是首页主模块。', 'home_module', { moduleId: P.moduleId }],
  ['bodian_ai_playlist_detail', '获取 AI 推荐歌单详情，完整曲目在 musicList 字段。', 'ai_playlist_detail', { index: P.index }],
  ['bodian_personal_fm', '获取个性化推荐（私人电台）歌曲列表，无需登录。', 'personal_fm', {}],

  // 曲库详情
  ['bodian_playlist_detail', '按歌单 ID 查询歌单信息。', 'playlist_detail', { id: P.id, source: P.source }],
  ['bodian_playlist_tracks', '分页获取歌单内的歌曲列表。', 'playlist_tracks', { id: P.id, source: P.source, limit: P.limit, offset: P.offset }],
  ['bodian_album_detail', '按专辑 ID 查询专辑信息。', 'album_detail', { id: P.id }],
  ['bodian_album_tracks', '分页获取专辑曲目。', 'album_tracks', { id: P.id, limit: P.limit, offset: P.offset }],
  ['bodian_artist_detail', '按歌手 ID 查询歌手信息。', 'artist_detail', { id: P.id }],
  ['bodian_artist_songs', '分页获取歌手热门歌曲。', 'artist_songs', { id: P.id, limit: P.limit, offset: P.offset }],
  ['bodian_artist_albums', '分页获取歌手的专辑。', 'artist_albums', { id: P.id, limit: P.limit, offset: P.offset }],

  // 播放与歌词
  ['bodian_audio', '获取歌曲可播放的音频直链。质量 standard/high/lossless/hires（hires 回退 flac）。仅限中国大陆网络。', 'audio', { id: P.id, quality: P.quality, freeSign: P.freeSign }],
  ['bodian_lyrics', '按歌曲 ID 获取歌词，返回 mainText（行歌词）与 wordByWordText（逐字 AWLRC 或 null）。', 'lyrics', { id: P.id }],

  // 登录与账号
  ['bodian_login_qr_key', '第一步：申请扫码登录密钥，返回 { key }。有效期 5 分钟。', 'login_qr_key', {}],
  ['bodian_login_qr_create', '第二步：用 key 生成二维码，返回可直接用浏览器打开的 imageUrl（HTTP 地址）和备用 dataUrl。用波点音乐 App 扫码。', 'login_qr_create', { key: P.key }],
  ['bodian_login_qr_check', '第三步：轮询扫码状态（间隔至少 2 秒）。状态 waiting/scanned/confirmed/expired，confirmed 表示登录成功并已保存会话。', 'login_qr_check', { key: P.key }],
  ['bodian_login_qr_cancel', '取消一次扫码登录。', 'login_qr_cancel', { key: P.key }],
  ['bodian_login_status', '查看本地已登录的用户信息（不做实时鉴权）。', 'login_status', {}],
  ['bodian_logout', '退出登录，清除本地会话。', 'logout', {}],

  // 个人曲库（需登录）
  ['bodian_user_playlists', '获取当前账号的歌单：自建 owned、红心 liked、收藏 collected。需登录。', 'user_playlists', { limit: P.limit, offset: P.offset }],
  ['bodian_user_albums', '获取当前账号收藏的专辑。需登录。', 'user_albums', { limit: P.limit, offset: P.offset }],
  ['bodian_liked_songs', '获取当前账号的红心歌曲列表。需登录。', 'liked_songs', { limit: P.limit, offset: P.offset }],

  // 写入操作（需登录）
  ['bodian_like_song', '收藏/取消收藏歌曲到系统红心歌单。需登录。', 'like_song', { id: P.id, liked: P.liked }],
  ['bodian_playlist_tracks_add', '向自己创建的歌单批量添加歌曲。需登录，歌单须属于当前账号。', 'playlist_tracks_add', { id: P.id, trackIds: P.trackIds }],
  ['bodian_playlist_tracks_del', '从自己创建的歌单批量移除歌曲。需登录，歌单须属于当前账号。', 'playlist_tracks_del', { id: P.id, trackIds: P.trackIds }],

  // 播放（本地 DLNA 推流到小爱音箱）——唯一一个不走 api.request 的工具
  ['bodian_play', '搜索歌曲并在小爱音箱上播放：自动选原唱版本、拿完整版直链、通过 DLNA 推流到小爱音箱。query 为歌名或歌手+歌名，quality 可选 standard/high/lossless/hires（默认 high）。需账号已登录且小爱音箱在线。', '__play__', { query: P.query, quality: P.quality }],
];

function stripUndefined(args) {
  const out = {};
  for (const [k, v] of Object.entries(args || {})) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

// 本地播放：搜歌 -> 智能选歌 -> 拿完整版直链 -> 调 note3 上的 dlna_push.py 推流到小爱音箱
async function playLocal(query, quality) {
  const sr = await api.request('search', { query, limit: 20 });
  if (!sr.ok || !sr.data || !sr.data.resultList || !sr.data.resultList.length) {
    throw new Error(sr.ok ? '搜索无结果' : `搜索失败 [${sr.error.code}]: ${sr.error.message}`);
  }
  const list = sr.data.resultList;

  // 排除伴奏/翻唱/DJ/Live 等，优先原唱、歌名完全匹配
  const bad = /伴奏|纯音乐|dj|串烧|live|翻唱|remix|抒情|钢琴版|节拍|inst\b|cover/i;
  const clean = list.filter(x => !bad.test(x.name || '') && !bad.test(x.songName || ''));
  const candidates = clean.length ? clean : list;
  const q = query.replace(/\s+/g, '');
  const score = (x) => {
    const nm = (x.name || x.songName || '').replace(/\s+/g, '');
    let s = 0;
    if (nm === q) s += 100;
    else if (q.includes(nm) || nm.includes(q)) s += 50;
    if (x.isOriginal === 1) s += 20;
    return s;
  };
  candidates.sort((a, b) => score(b) - score(a));
  const song = candidates[0];
  const id = String(song.id);
  const title = `${song.artist || ''} - ${song.name || song.songName || ''}`.replace(/^\s*-\s*/, '');

  const ar = await api.request('audio', { id, quality });
  if (!ar.ok || !ar.data || !ar.data.url) {
    throw new Error(ar.ok ? '获取直链失败' : `获取直链失败 [${ar.error.code}]: ${ar.error.message}`);
  }

  const pushOut = execFileSync('/opt/homeassistant/bin/python',
    ['/usr/local/bin/dlna_push.py', ar.data.url, title],
    { encoding: 'utf8', timeout: 90000 });

  return {
    ok: true,
    query,
    selected: { id, title, album: song.album, duration: song.duration },
    quality: ar.data.quality,
    push: pushOut.trim(),
  };
}

function buildServer() {
  const server = new McpServer({
    name: 'bodian-music-mcp',
    version: '1.0.0',
    capabilities: { tools: {} },
    instructions: '波点音乐 MCP：可搜索歌曲、查看歌单/专辑/歌手、获取音频直链与歌词、扫码登录并管理个人曲库。播放接口仅限中国大陆网络。',
  });

  for (const [name, description, operation, schema] of TOOLS) {
    server.tool(name, description, schema, async (args) => {
      try {
        // 本地播放不走库 API，直接调 note3 上的 DLNA 推流脚本
        if (operation === '__play__') {
          const data = await playLocal(String(args.query || '').trim(), args.quality || 'high');
          return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
        }
        const result = await api.request(operation, stripUndefined(args));
        if (result.ok) {
          // 二维码：落盘为 PNG，HTTP 模式下额外返回可直接打开的 URL
          if (operation === 'login_qr_create' && result.data && result.data.imageUrl) {
            const dataUrl = result.data.imageUrl;
            const base64 = dataUrl.replace(/^data:image\/png;base64,/, '');
            try {
              fs.mkdirSync(DATA_DIR, { recursive: true });
              fs.writeFileSync(path.join(DATA_DIR, 'login-qr.png'), Buffer.from(base64, 'base64'));
            } catch (e) {
              console.error('[qr] 写入二维码文件失败:', e.message);
            }
            const out = { ...result.data };
            if (TRANSPORT !== 'stdio') {
              const publicHost = HOST === '0.0.0.0' ? '127.0.0.1' : HOST;
              out.imageUrl = `http://${publicHost}:${PORT}/qr.png`;
              out.dataUrl = dataUrl;
            }
            return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] };
          }
          return { content: [{ type: 'text', text: JSON.stringify(result.data, null, 2) }] };
        }
        return {
          content: [{ type: 'text', text: `波点音乐错误 [${result.error.code}]: ${result.error.message}` }],
          isError: true,
        };
      } catch (err) {
        return {
          content: [{ type: 'text', text: `调用失败: ${err && err.message ? err.message : String(err)}` }],
          isError: true,
        };
      }
    });
  }

  return server;
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

async function runHttp() {
  const express = require('express');
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));

  // 鉴权必须在所有敏感路由之前注册（/qr.png 二维码可扫码登录，必须受保护）。
  // /health 保持公开，便于监控检查。
  if (API_KEY) {
    app.use((req, res, next) => {
      if (req.path === '/health') return next();
      const supplied = req.header('x-api-key') || (req.header('authorization') || '').replace(/^Bearer\s+/i, '');
      if (!supplied || !safeEqual(supplied, API_KEY)) {
        return res.status(401).json({ error: 'unauthorized' });
      }
      next();
    });
  }

  // 兼容宽松客户端（如超级小爱）：新版 SDK 要求 Accept 同时含 application/json 与
  // text/event-stream，否则回 406。这里在 /mcp 路由前把 Accept 补齐，避免被 406 拒绝。
  app.use((req, _res, next) => {
    if (req.path === '/mcp') {
      const accept = String(req.headers.accept || '');
      const hasJson = accept.includes('application/json');
      const hasSse = accept.includes('text/event-stream');
      if (!hasJson || !hasSse) {
        const parts = [];
        if (!hasJson) parts.push('application/json');
        if (!hasSse) parts.push('text/event-stream');
        req.headers.accept = (accept && accept !== '*/*' ? accept + ', ' : '') + parts.join(', ');
      }
    }
    next();
  });

  app.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'bodian-music-mcp', transport: 'streamable-http', tools: TOOLS.length });
  });

  // 扫码登录二维码（供浏览器直接打开扫码）
  app.get('/qr.png', (_req, res) => {
    const file = path.join(DATA_DIR, 'login-qr.png');
    if (!fs.existsSync(file)) {
      return res.status(404).type('text').send('尚无二维码，请先调用 bodian_login_qr_key 和 bodian_login_qr_create。');
    }
    res.set('Cache-Control', 'no-store');
    res.type('png').sendFile(file);
  });

  // 无状态模式：每个请求创建独立 server + transport，天然支持并发，无需会话粘滞。
  app.all('/mcp', async (req, res) => {
    const server = buildServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { try { transport.close(); server.close(); } catch { /* ignore */ } });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error('[mcp] 处理请求失败:', err);
      if (!res.headersSent) res.status(500).json({ error: 'internal error' });
    }
  });

  app.listen(PORT, HOST, () => {
    console.log(`波点音乐 MCP 已启动: http://${HOST}:${PORT}/mcp`);
    console.log(`健康检查: http://${HOST}:${PORT}/health`);
    console.log(`工具数: ${TOOLS.length}  数据目录: ${DATA_DIR}`);
    console.log(`已登录: ${sessions.get() ? sessions.get().user.nickname : '否（需扫码登录）'}`);
  });
}

async function runStdio() {
  const server = buildServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`波点音乐 MCP (stdio) 已启动，工具数: ${TOOLS.length}`);
}

(async () => {
  try {
    if (TRANSPORT === 'stdio') await runStdio();
    else await runHttp();
  } catch (err) {
    console.error('启动失败:', err);
    process.exit(1);
  }
})();
