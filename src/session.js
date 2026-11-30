'use strict';

// 将会话与 deviceId 持久化到本地文件，重启后无需重新扫码登录。
// token 属于敏感信息，仅落到本文件（权限 0600），不要打印到日志。

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function loadOrCreateDeviceId(dataDir) {
  ensureDir(dataDir);
  const file = path.join(dataDir, 'device.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof parsed.deviceId === 'string' && /^[a-f0-9]{32}$/.test(parsed.deviceId)) {
      return parsed.deviceId;
    }
  } catch {
    // 文件不存在或损坏，重新生成
  }
  const deviceId = crypto.randomBytes(16).toString('hex');
  fs.writeFileSync(file, JSON.stringify({ deviceId }, null, 2), { mode: 0o600 });
  return deviceId;
}

// 实现 BodianSessionStore 接口：get/set/clear + 只读 revision。
// 每次 set/clear 都必须递增 revision，库用它来丢弃过期的异步请求。
function createFileSessionStore(dataDir) {
  ensureDir(dataDir);
  const file = path.join(dataDir, 'session.json');
  let state = { revision: 1, session: null, updatedAt: null };

  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && typeof parsed.revision === 'number') {
      state = {
        revision: parsed.revision,
        session: parsed.session && typeof parsed.session === 'object' ? parsed.session : null,
        updatedAt: parsed.updatedAt || null,
      };
    }
  } catch {
    // 首次运行
  }

  const persist = () => {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch { /* 非 POSIX 系统忽略 */ }
  };

  return {
    get revision() { return state.revision; },
    get() { return state.session; },
    set(session) {
      state.revision += 1;
      state.session = session;
      state.updatedAt = new Date().toISOString();
      persist();
    },
    clear() {
      state.revision += 1;
      state.session = null;
      state.updatedAt = new Date().toISOString();
      persist();
    },
  };
}

module.exports = { loadOrCreateDeviceId, createFileSessionStore };
