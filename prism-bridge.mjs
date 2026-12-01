#!/usr/bin/env node
/**
 * Prism Bridge —— 浏览器与本机 Prism 之间的最小中继
 *
 * 只做附件模式需要的四件事：
 *   POST /cache/write   把上传的 .prism 写成本地缓存文件
 *   POST /cache/read    读回缓存文件（保存后回传服务端）
 *   POST /open          用 Prism 打开缓存文件
 *   GET  /watch?path=   返回文件 mtime/size，用于判断 Prism 是否保存
 *
 * 不读剪贴板、不复制图表、不截图。
 *
 * 环境变量：
 *   PRISM_BRIDGE_PORT    默认 52300
 *   PRISM_BRIDGE_ROOT    允许访问的根目录，默认 $HOME
 *   PRISM_APP            Prism 应用名，默认自动识别
 *   PRISM_BRIDGE_TOKEN   访问 token；不设置则读 .prism-bridge-token
 *   PRISM_BRIDGE_ORIGINS 允许的 Origin，逗号分隔；默认放行 localhost/127.0.0.1
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PRISM_BRIDGE_PORT || 52300);
const ROOT = path.resolve(process.env.PRISM_BRIDGE_ROOT || os.homedir());
const IS_WIN = process.platform === 'win32';
const CACHE_DIR = IS_WIN
    ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'PrismBridge', 'cache')
    : path.join(os.homedir(), 'Library', 'Application Support', 'PrismBridge', 'cache');
const APP = process.env.PRISM_APP || detectPrismApp() || (IS_WIN ? 'prism.exe' : 'GraphPad Prism');
const TOKEN = process.env.PRISM_BRIDGE_TOKEN || ensureToken();
const ALLOW_EXT = new Set(['.prism', '.pzfx', '.prz']);
const sessions = new Map();

function detectPrismApp() {
    if (IS_WIN) {
        const candidates = [
            path.join(process.env.ProgramFiles || 'C:\\Program Files', 'GraphPad', 'Prism', 'prism.exe'),
            path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'GraphPad', 'Prism', 'prism.exe')
        ];
        for (const p of candidates) {
            if (fs.existsSync(p)) return p;
        }
        return '';
    }
    const dirs = ['/Applications', path.join(os.homedir(), 'Applications')];
    for (const dir of dirs) {
        try {
            const hit = fs.readdirSync(dir).find((n) => /^(GraphPad )?Prism.*\.app$/i.test(n));
            if (hit) return hit.replace(/\.app$/i, '');
        } catch {
            /* 目录不存在时忽略 */
        }
    }
    return '';
}

function ensureToken() {
    const p = process.env.PRISM_BRIDGE_TOKEN_FILE || path.join(__dirname, '.prism-bridge-token');
    try {
        const existing = fs.readFileSync(p, 'utf8').trim();
        if (existing) return existing;
    } catch {
        /* 首次运行，下面生成 */
    }
    const token = crypto.randomBytes(16).toString('hex');
    fs.writeFileSync(p, token + '\n', 'utf8');
    return token;
}

function json(res, status, data) {
    const body = JSON.stringify(data);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': body.length,
        'Cache-Control': 'no-store'
    });
    res.end(body);
}

function readBody(req, limit = 1024 * 1024) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on('data', (c) => {
            size += c.length;
            if (size > limit) {
                reject(new Error('body too large'));
                req.destroy();
                return;
            }
            chunks.push(c);
        });
        req.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            if (!text) return resolve({});
            try {
                resolve(JSON.parse(text));
            } catch {
                reject(new Error('invalid json'));
            }
        });
        req.on('error', reject);
    });
}

function readRaw(req, limit = 100 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on('data', (c) => {
            size += c.length;
            if (size > limit) {
                reject(new Error('file too large'));
                req.destroy();
                return;
            }
            chunks.push(c);
        });
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', reject);
    });
}

function safePath(input) {
    if (!input || typeof input !== 'string') throw new Error('缺少 path');
    const p = path.resolve(input);
    const real = fs.existsSync(p) ? fs.realpathSync(p) : p;
    const rel = path.relative(ROOT, real);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('路径不在允许目录内');
    if (!ALLOW_EXT.has(path.extname(real).toLowerCase())) throw new Error('不支持的文件类型');
    return real;
}

function statOf(p) {
    const st = fs.statSync(p);
    return { mtime: Math.round(st.mtimeMs), size: st.size };
}

function originAllowed(origin) {
    if (!origin) return false;
    const env = process.env.PRISM_BRIDGE_ORIGINS;
    if (env) {
        return env.split(',').map((s) => s.trim()).filter(Boolean).includes(origin);
    }
    return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

function cors(req, res) {
    const origin = req.headers.origin;
    if (origin && originAllowed(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-prism-token, x-file-name');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
}

function runOpen(args) {
    return new Promise((resolve, reject) => {
        const child = spawn('open', args, { stdio: 'ignore' });
        child.on('error', reject);
        child.on('exit', (code) => {
            if (code === 0) resolve();
            else reject(new Error(`open 退出码 ${code}`));
        });
    });
}

async function openWithPrism(file) {
    if (IS_WIN) {
        // 直接 spawn prism.exe <file> 会被 Prism 11 的 Welcome / 许可证提醒挡住，
        // 文件参数经常丢失。改走 Prism.Command 自动化，保证文档真正加载。
        await new Promise((resolve, reject) => {
            const script = path.join(__dirname, 'tools', 'prismopen.ps1');
            const child = spawn(
                'powershell.exe',
                ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-PrismFile', file],
                { detached: true, stdio: 'ignore', windowsHide: true }
            );
            child.on('error', reject);
            child.unref();
            resolve();
        });
        return;
    }
    try {
        await runOpen(['-a', APP, file]);
    } catch {
        await runOpen([file]);
    }
}

const watched = new Set();

function watchLoop(file) {
    if (watched.has(file)) return;
    watched.add(file);
    const timer = setInterval(() => {
        const s = sessions.get(file);
        if (!s) {
            clearInterval(timer);
            watched.delete(file);
            return;
        }
        try {
            const st = statOf(file);
            if (st.mtime !== s.baseline.mtime || st.size !== s.baseline.size) {
                s.dirty = true;
                s.savedAt = Date.now();
            }
        } catch {
            /* 文件被移走时忽略 */
        }
    }, 400);
}

const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    const route = `${req.method} ${url.pathname}`;

    if (req.method === 'OPTIONS') {
        cors(req, res);
        res.writeHead(204);
        return res.end();
    }
    cors(req, res);

    if (url.pathname !== '/health') {
        const got = req.headers['x-prism-token'] || url.searchParams.get('token');
        if (!TOKEN || got !== TOKEN) {
            return json(res, 401, { ok: false, error: 'token 不匹配' });
        }
    }

    try {
        if (route === 'GET /health') {
            return json(res, 200, { ok: true, platform: process.platform, app: APP, root: ROOT });
        }

        if (route === 'POST /cache/write') {
            const buf = await readRaw(req);
            if (!buf.length) return json(res, 400, { ok: false, error: 'empty_file' });
            const name = String(req.headers['x-file-name'] || 'prism-file.prism');
            const ext = path.extname(name).toLowerCase();
            if (!ALLOW_EXT.has(ext)) {
                return json(res, 415, { ok: false, error: 'unsupported_ext', hint: '只接受 .prism / .pzfx / .prz' });
            }
            fs.mkdirSync(CACHE_DIR, { recursive: true });
            const safeName = `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}${ext}`;
            const full = path.join(CACHE_DIR, safeName);
            fs.writeFileSync(full, buf);
            return json(res, 200, { ok: true, path: full, name: safeName, size: buf.length });
        }

        if (route === 'POST /cache/read') {
            const body = await readBody(req);
            const file = safePath(body.path);
            const buf = fs.readFileSync(file);
            res.writeHead(200, {
                'Content-Type': 'application/octet-stream',
                'Content-Length': buf.length,
                'X-Prism-Hash': crypto.createHash('sha1').update(buf).digest('hex').slice(0, 12)
            });
            res.end(buf);
            return;
        }

        if (route === 'POST /open') {
            const body = await readBody(req);
            const file = safePath(body.path);
            const st = statOf(file);
            sessions.set(file, { baseline: st, dirty: false, savedAt: 0 });
            watchLoop(file);
            await openWithPrism(file);
            return json(res, 200, { ok: true, path: file, ...st });
        }

        if (route === 'GET /watch') {
            const file = safePath(url.searchParams.get('path'));
            const st = statOf(file);
            let s = sessions.get(file);
            if (!s) {
                s = { baseline: st, dirty: false, savedAt: 0 };
                sessions.set(file, s);
                watchLoop(file);
            }
            const dirty = st.mtime !== s.baseline.mtime || st.size !== s.baseline.size;
            if (dirty) s.dirty = true;
            return json(res, 200, {
                path: file,
                ...st,
                dirty: dirty || s.dirty,
                savedAt: s.savedAt
            });
        }

        return json(res, 404, { ok: false, error: 'not found' });
    } catch (err) {
        return json(res, 400, { ok: false, error: String(err.message || err) });
    }
});

server.listen(PORT, '127.0.0.1', () => {
    console.log(`Prism Bridge: http://127.0.0.1:${PORT}  app=${APP}  root=${ROOT}`);
    console.log(TOKEN ? 'token: 已配置' : 'token: 未配置（请先运行 start.sh 生成）');
});
