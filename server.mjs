#!/usr/bin/env node
/**
 * GraphPad Prism 附件预览服务（零依赖）
 *
 * 独立附件模式：上传 .prism/.pzfx 时一次性生成全部 Graph 的 PNG；
 * 之后预览只读 PNG，只有“本地编辑”才打开 Prism。
 * 不依赖编辑器，不复制图表，不读剪贴板。
 *
 *   GET  /api/prism?action=config                 下发 Bridge 地址与 token
 *   POST /api/prism?action=prismasset             上传工程，返回资产 id 与预览
 *   GET  /api/prism?action=prismassetinfo&id=...  读取资产状态
 *   GET  /api/prism?action=prismassetpreviewgen&id=...  重新生成全部图预览
 *   GET  /api/prism?action=prismassetgraphpreview&id=...&graph=...  补生成指定图（维护用）
 *   POST /api/prism?action=prismassetupdate       本地保存后回传新文件
 *
 * 环境变量：
 *   PRISM_PORT        默认 8899
 *   PRISM_BRIDGE_URL  默认 http://127.0.0.1:52300
 *   PRISM_APP         Prism 应用名，默认 GraphPad Prism
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = path.dirname(fileURLToPath(import.meta.url));
const STORAGE_DIR = path.join(PROJECT_ROOT, 'storage');
const IMAGE_DIR = path.join(STORAGE_DIR, 'images');
const ASSET_DIR = path.join(STORAGE_DIR, 'assets');
const RENDER_DIR = path.join(STORAGE_DIR, 'renders');
const PRISMGRAPH = path.join(PROJECT_ROOT, 'tools', 'prismgraph.py');
const PZFX2PRISM = path.join(PROJECT_ROOT, 'tools', 'pzfx2prism.ps1');
const PYTHON = process.platform === 'win32' ? 'python' : 'python3';
const IS_WINDOWS = process.platform === 'win32';
let previewError = '';

const PORT = Number(process.env.PRISM_PORT || process.env.PRISM_DEMO_PORT || 8899);
const BRIDGE_URL = process.env.PRISM_BRIDGE_URL || 'http://127.0.0.1:52300';
const BRIDGE_APP = process.env.PRISM_APP || 'GraphPad Prism';

for (const dir of [IMAGE_DIR, ASSET_DIR, RENDER_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
}

/* ------------------------------ token ------------------------------ */

const TOKEN_FILE = path.join(PROJECT_ROOT, '.prism-bridge-token');

function ensureToken() {
    if (fs.existsSync(TOKEN_FILE)) {
        const token = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
        if (token) return token;
    }
    const token = crypto.randomBytes(16).toString('hex');
    fs.writeFileSync(TOKEN_FILE, token + '\n', 'utf8');
    return token;
}

const BRIDGE_TOKEN = ensureToken();

/* --------------------------- multipart ---------------------------- */

function parseMultipart(buffer, contentType) {
    const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
    if (!m) throw new Error('缺少 multipart boundary');
    const boundary = Buffer.from('--' + (m[1] || m[2]));

    const fields = {};
    const files = {};
    let pos = 0;

    while (true) {
        const start = buffer.indexOf(boundary, pos);
        if (start === -1) break;
        pos = start + boundary.length;
        if (buffer.slice(pos, pos + 2).toString() === '--') break;
        if (buffer.slice(pos, pos + 2).toString() === '\r\n') pos += 2;

        const headEnd = buffer.indexOf('\r\n\r\n', pos);
        if (headEnd === -1) break;
        const headers = buffer.slice(pos, headEnd).toString('utf8');
        const contentStart = headEnd + 4;
        const next = buffer.indexOf(boundary, contentStart);
        const contentEnd = next === -1 ? buffer.length : next - 2;
        const content = buffer.slice(contentStart, contentEnd);

        const nameMatch = /name="([^"]+)"/i.exec(headers);
        const filenameMatch = /filename="([^"]*)"/i.exec(headers);
        if (nameMatch) {
            if (filenameMatch) {
                files[nameMatch[1]] = { filename: filenameMatch[1], data: content };
            } else {
                fields[nameMatch[1]] = content.toString('utf8');
            }
        }
        pos = next === -1 ? buffer.length : next;
    }
    return { fields, files };
}

function collectBody(req, limit = 100 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on('data', (c) => {
            size += c.length;
            if (size > limit) {
                reject(new Error('文件超过上限'));
                req.destroy();
                return;
            }
            chunks.push(c);
        });
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', reject);
    });
}

/* ------------------------------ utils ------------------------------ */

function sendJson(res, status, data) {
    const body = Buffer.from(JSON.stringify(data));
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': body.length,
        'Cache-Control': 'no-store'
    });
    res.end(body);
}

function extOf(name, fallback = '.prism') {
    const e = path.extname(String(name || '')).toLowerCase();
    return e || fallback;
}

function saveUpload(file, dir) {
    const ext = extOf(file.filename, '.prism');
    const name = `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}${ext}`;
    const full = path.join(dir, name);
    fs.writeFileSync(full, file.data);
    return {
        name,
        full,
        size: file.data.length,
        sha1: crypto.createHash('sha1').update(file.data).digest('hex')
    };
}

function relUrl(dir, name) {
    return '/' + path.relative(PROJECT_ROOT, path.join(dir, name)).split(path.sep).join('/');
}

function assetMetaFile(id) {
    return path.join(ASSET_DIR, String(id).replace(/[^\w.-]/g, '_') + '.json');
}

function readAssetMeta(id) {
    try { return JSON.parse(fs.readFileSync(assetMetaFile(id), 'utf8')); } catch { return null; }
}

function previewMetaFile(id) {
    return path.join(RENDER_DIR, String(id).replace(/[^\w.-]/g, '_') + '.preview.json');
}

function readPreviewMeta(id) {
    try { return JSON.parse(fs.readFileSync(previewMetaFile(id), 'utf8')); } catch { return null; }
}

function assetSource(meta) {
    const full = path.resolve(PROJECT_ROOT, String(meta.storage || '').replace(/^\/+/, ''));
    if (!full.startsWith(PROJECT_ROOT + path.sep)) throw new Error('资产路径越界');
    return full;
}

function cleanToolError(output) {
    const lines = String(output || '').split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('+') && !line.startsWith('At ')
            && !/CategoryInfo|FullyQualifiedErrorId/.test(line));
    return lines.slice(-1)[0] || '';
}

/**
 * .prism is a zip with document.json, so prismgraph.py can enumerate it.
 * .pzfx has no such zip: its graph section is proprietary compressed binary.
 * Convert it once per file version with a real Prism 10/11 install, then feed
 * the resulting .prism into the same renderer. The uploaded .pzfx remains the
 * file used by "本地编辑"; only preview rendering uses the converted copy.
 */
function previewSource(id, meta) {
    const source = assetSource(meta);
    if (extOf(meta.name || source) !== '.pzfx') return source;

    const safeId = String(id).replace(/[^\w.-]/g, '_');
    const converted = path.join(RENDER_DIR, safeId + '.pzfx.prism');
    const stamp = converted + '.sha1';
    try {
        if (fs.existsSync(converted) && fs.statSync(converted).size > 0 &&
            fs.readFileSync(stamp, 'utf8').trim() === meta.sha1) {
            return converted;
        }
    } catch { /* regenerate below */ }

    previewError = '';
    if (!IS_WINDOWS || !fs.existsSync(PZFX2PRISM)) {
        previewError = '.pzfx 预览需要 Windows 上的 Prism 10/11 转换器';
        return null;
    }

    try { fs.rmSync(converted, { force: true }); } catch { }
    try { fs.rmSync(stamp, { force: true }); } catch { }

    const result = spawnSync('powershell.exe', [
        '-NoProfile', '-ExecutionPolicy', 'Bypass',
        '-File', PZFX2PRISM,
        '-InputFile', source,
        '-OutputFile', converted
    ], { timeout: 300000, encoding: 'utf8' });

    if (result.status !== 0 || !fs.existsSync(converted) || fs.statSync(converted).size === 0) {
        const detail = cleanToolError(result.stderr || result.stdout);
        previewError = detail || 'Prism 未能把 .pzfx 另存为 .prism';
        try { fs.rmSync(converted, { force: true }); } catch { }
        return null;
    }

    fs.writeFileSync(stamp, String(meta.sha1 || '') + '\n', 'utf8');
    return converted;
}

/* --------------------------- QuickLook ---------------------------- */

function listGraphSheets(source) {
    if (!fs.existsSync(source) || !fs.existsSync(PRISMGRAPH)) return null;
    const result = spawnSync(PYTHON, [PRISMGRAPH, 'list', source], { timeout: 20000, encoding: 'utf8' });
    if (result.status !== 0) return null;
    try {
        const info = JSON.parse(result.stdout);
        if (!info || !Array.isArray(info.graphs) || !info.graphs.length) return null;
        return info;
    } catch {
        return null;
    }
}

function renderGraphSheet(id, meta, graphId, sourceOverride) {
    const source = sourceOverride || assetSource(meta);
    if (!fs.existsSync(source) || !fs.existsSync(PRISMGRAPH)) return null;
    const safeId = String(id).replace(/[^\w.-]/g, '_');
    const fileName = safeId + '-' + String(graphId).slice(0, 8) + '-' + Date.now() + '.png';
    const outFile = path.join(IMAGE_DIR, fileName);
    const result = spawnSync(PYTHON, [PRISMGRAPH, 'render', source, graphId, outFile], {
        timeout: 90000,
        encoding: 'utf8'
    });
    if (result.status !== 0 || !fs.existsSync(outFile)) {
        if (!previewError) {
            const output = String(result.stderr || result.stdout || '');
            const ole = output.match(/Prism OLE render failed:\s*0x[0-9A-Fa-f]+/);
            previewError = ole ? ole[0] : (cleanToolError(output) || 'Prism 未能渲染该 Graph');
        }
        return null;
    }
    const sha1 = crypto.createHash('sha1').update(fs.readFileSync(outFile)).digest('hex');
    return { url: relUrl(IMAGE_DIR, fileName), sha1 };
}

function previewPayload(id) {
    const prev = readPreviewMeta(id);
    if (!prev) return null;
    const previews = {};
    Object.keys(prev.previews || {}).forEach((gid) => {
        previews[gid] = prev.previews[gid].url;
    });
    return {
        url: prev.activeGraph && prev.previews && prev.previews[prev.activeGraph]
            ? prev.previews[prev.activeGraph].url
            : '',
        version: prev.version || 0,
        activeGraph: prev.activeGraph || '',
        graphs: prev.graphs || [],
        previews
    };
}

function generateAssetPreview(id, meta, options = {}) {
    previewError = '';
    const source = previewSource(id, meta);
    if (!source) return null;
    const info = listGraphSheets(source);
    if (!info) {
        if (!previewError) previewError = '无法枚举 Prism Graph';
        return null;
    }

    const prev = readPreviewMeta(id);
    const sameSource = prev && prev.sourceSha1 === meta.sha1;
    const previews = (sameSource && !options.reset) ? Object.assign({}, prev.previews || {}) : {};

    let requested = options.graphId;
    if (!requested && sameSource && prev.activeGraph) requested = prev.activeGraph;
    if (!requested) requested = info.current;
    if (!info.graphs.some((g) => g.id === requested)) requested = info.graphs[0].id;

    // Upload / update / manual refresh renders every Graph sheet once and stores
    // the PNGs on disk. Normal tab switching then only reads those PNGs.
    const wanted = options.all
        ? [requested].concat(info.graphs.map((g) => g.id).filter((gid) => gid !== requested))
        : [requested];

    for (const gid of wanted) {
        if (!options.reset && previews[gid]) continue;
        const rendered = renderGraphSheet(id, meta, gid, source);
        if (rendered) previews[gid] = rendered;
    }

    let active = previews[requested] ? requested : '';
    if (!active) {
        active = Object.keys(previews)[0] || '';
    }
    if (!active) {
        // A partial failure on the requested graph should not hide other graphs
        // that may still be renderable.
        for (let i = 0; i < info.graphs.length; i += 1) {
            const gid = info.graphs[i].id;
            if (previews[gid]) { active = gid; break; }
            const rendered = renderGraphSheet(id, meta, gid, source);
            if (rendered) {
                previews[gid] = rendered;
                active = gid;
                break;
            }
        }
    }
    if (!active) {
        if (!previewError) previewError = 'Prism 未产出任何 Graph PNG';
        return null;
    }

    const version = prev ? (prev.version || 0) + 1 : 1;
    fs.writeFileSync(previewMetaFile(id), JSON.stringify({
        id,
        version,
        activeGraph: active,
        graphs: info.graphs,
        previews,
        source: IS_WINDOWS ? 'ole-emf-graphs' : 'quicklook-graphs',
        sourceSha1: meta.sha1,
        createdAt: new Date().toISOString()
    }, null, 2));

    return previewPayload(id);
}

/* ------------------------------ api ------------------------------- */

function publicConfig() {
    return {
        prismBridge: {
            url: BRIDGE_URL,
            token: BRIDGE_TOKEN,
            appName: BRIDGE_APP
        }
    };
}

async function handleApi(req, res) {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    const action = url.searchParams.get('action') || 'config';

    if (action === 'config') {
        return sendJson(res, 200, publicConfig());
    }

    if (action === 'prismassetinfo') {
        const id = url.searchParams.get('id') || '';
        const meta = readAssetMeta(id);
        if (!meta) return sendJson(res, 404, { state: '资产不存在' });
        const preview = previewPayload(id);
        return sendJson(res, 200, {
            state: 'SUCCESS',
            ...meta,
            version: meta.version || 1,
            previewUrl: preview ? preview.url : '',
            previewVersion: preview ? preview.version : 0,
            activeGraph: preview ? preview.activeGraph : '',
            graphs: preview ? preview.graphs : [],
            previews: preview ? preview.previews : {}
        });
    }

    if (action === 'prismassetpreviewgen') {
        const id = url.searchParams.get('id') || '';
        const meta = readAssetMeta(id);
        if (!meta) return sendJson(res, 404, { state: '资产不存在' });
        const preview = generateAssetPreview(id, meta, { reset: true, all: true });
        if (!preview) return sendJson(res, 500, { state: '预览生成失败', detail: previewError || '预览引擎未能生成缩略图' });
        return sendJson(res, 200, {
            state: 'SUCCESS',
            id,
            url: preview.url,
            version: preview.version,
            activeGraph: preview.activeGraph,
            graphs: preview.graphs,
            previews: preview.previews
        });
    }

    if (action === 'prismassetgraphpreview') {
        const id = url.searchParams.get('id') || '';
        const graph = url.searchParams.get('graph') || '';
        const meta = readAssetMeta(id);
        if (!meta) return sendJson(res, 404, { state: '资产不存在' });

        const prev = readPreviewMeta(id);
        if (prev && prev.sourceSha1 === meta.sha1 && prev.previews && prev.previews[graph]) {
            return sendJson(res, 200, {
                state: 'SUCCESS',
                id,
                graph,
                url: prev.previews[graph].url,
                version: prev.version || 0,
                activeGraph: prev.activeGraph || graph,
                graphs: prev.graphs || [],
                previews: previewPayload(id).previews
            });
        }

        const preview = generateAssetPreview(id, meta, { graphId: graph });
        if (!preview) return sendJson(res, 500, { state: '预览生成失败', detail: '预览引擎未能生成该图预览' });
        return sendJson(res, 200, {
            state: 'SUCCESS',
            id,
            graph,
            url: preview.previews[graph] || preview.url,
            version: preview.version,
            activeGraph: preview.activeGraph,
            graphs: preview.graphs,
            previews: preview.previews
        });
    }

    if (req.method !== 'POST') {
        return sendJson(res, 405, { state: '请求方法错误' });
    }

    const raw = await collectBody(req);
    let parsed;
    try {
        parsed = parseMultipart(raw, req.headers['content-type']);
    } catch (err) {
        return sendJson(res, 200, { state: '解析上传内容失败：' + err.message });
    }

    const file = parsed.files.file;
    if (!file || !file.data.length) {
        return sendJson(res, 200, { state: '没有收到文件' });
    }

    if (action === 'prismasset') {
        const ext = extOf(file.filename, '.prism');
        if (!['.pzfx', '.prism', '.prz'].includes(ext)) {
            return sendJson(res, 200, { state: '不是 Prism 源文件：' + ext });
        }
        const saved = saveUpload(file, ASSET_DIR);
        const id = 'pa_' + crypto.createHash('sha1').update(file.filename + Date.now()).digest('hex').slice(0, 10);
        const meta = {
            id,
            name: file.filename,
            storage: relUrl(ASSET_DIR, saved.name),
            sha1: saved.sha1,
            size: saved.size,
            version: 1,
            createdAt: new Date().toISOString()
        };
        fs.writeFileSync(assetMetaFile(id), JSON.stringify(meta, null, 2));
        const preview = generateAssetPreview(id, meta, { reset: true, all: true });
        return sendJson(res, 200, {
            state: 'SUCCESS',
            id,
            url: meta.storage,
            name: file.filename,
            size: saved.size,
            sha1: saved.sha1,
            version: 1,
            previewUrl: preview ? preview.url : '',
            previewVersion: preview ? preview.version : 0,
            activeGraph: preview ? preview.activeGraph : '',
            graphs: preview ? preview.graphs : [],
            previews: preview ? preview.previews : {},
            previewError: preview ? '' : previewError
        });
    }

    if (action === 'prismassetupdate') {
        const id = parsed.fields.id || '';
        const meta = readAssetMeta(id);
        if (!meta) return sendJson(res, 200, { state: '资产不存在：' + id });
        const full = assetSource(meta);
        fs.writeFileSync(full, file.data);
        const sha1 = crypto.createHash('sha1').update(file.data).digest('hex');
        const next = {
            ...meta,
            sha1,
            size: file.data.length,
            version: (meta.version || 1) + 1,
            updatedAt: new Date().toISOString()
        };
        fs.writeFileSync(assetMetaFile(id), JSON.stringify(next, null, 2));
        const preview = generateAssetPreview(id, next, { reset: true, all: true });
        return sendJson(res, 200, {
            state: 'SUCCESS',
            id,
            url: next.storage,
            version: next.version,
            sha1,
            size: next.size,
            previewUrl: preview ? preview.url : '',
            previewVersion: preview ? preview.version : 0,
            activeGraph: preview ? preview.activeGraph : '',
            graphs: preview ? preview.graphs : [],
            previews: preview ? preview.previews : {},
            previewError: preview ? '' : previewError
        });
    }

    return sendJson(res, 200, { state: '未知 action：' + action });
}

/* ----------------------------- static ----------------------------- */

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.prism': 'application/octet-stream',
    '.pzfx': 'application/octet-stream',
    '.prz': 'application/octet-stream',
    '.pdf': 'application/pdf'
};

function serveStatic(req, res, pathname) {
    if (pathname === '/examples/prism-bridge/attachment.html') pathname = '/attachment.html';
    let rel = decodeURIComponent(pathname);
    if (rel === '/' || rel === '') rel = '/attachment.html';
    if (rel.endsWith('/')) rel += 'attachment.html';

    const full = path.resolve(PROJECT_ROOT, '.' + rel);
    if (!full.startsWith(PROJECT_ROOT + path.sep) && full !== PROJECT_ROOT) {
        res.writeHead(403);
        return res.end('forbidden');
    }

    fs.stat(full, (err, st) => {
        if (err || !st.isFile()) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            return res.end('404 ' + rel);
        }
        res.writeHead(200, {
            'Content-Type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream',
            'Content-Length': st.size,
            'Cache-Control': 'no-cache'
        });
        fs.createReadStream(full).pipe(res);
    });
}

/* ----------------------------- server ----------------------------- */

const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    if (url.pathname === '/api/prism') {
        handleApi(req, res).catch((err) => sendJson(res, 500, { state: '服务端错误：' + err.message }));
        return;
    }
    serveStatic(req, res, url.pathname);
});

server.listen(PORT, '127.0.0.1', () => {
    console.log(`Prism 附件服务: http://127.0.0.1:${PORT}/`);
    console.log(`Bridge: ${BRIDGE_URL}`);
});
