'use strict';
/**
 * scraper.js — 资讯文章抓取与解析核心模块
 *
 * 关键机制：
 * - 文章页 /n/{id} 为前端渲染空壳，无 SSR 正文；
 * - 因此统一转为分享页 /html/share/news/{id} 抓取，
 *   该页含完整 HTML：标题位于 <p class="title">（或 og:title），
 *   正文位于 <div id="zw"> 内的 <p> 段落（含 <img> 正文图）。
 *
 * 链接识别（本次新增需求）：
 * - 支持在混合文本（标题 + 链接等）中直接提取链接，忽略标题等非链接文字；
 * - 分享链接 …/html/share/news/1107079?source=…&sign=… 自动归一化为 …/n/1107079；
 * - 支持无协议头与任意子域（m./www.）。
 *
 * 正文格式增强（v1.1）：
 * - <h1>-<h6> 小标题整段按加粗输出（** 标记，复制时还原为 <strong>）；
 * - <p style="font-weight:bold"> 段落与 <span style="font-weight:bold"> 内联加粗同样支持；
 * - <strong>/<b> 包裹 <img> 时残留的裸 ** 标记自动丢弃，不进入正文；
 * - 嵌套 <p> 异常结构（如 <p><p>…</p>正文</p>）中未被包裹的游离正文也能解析；
 * - 报名/申报类超链接（如【奖项申报入口】）：段落后自动追加 200x200 二维码图，
 *   供公众号/打印场景读者扫码访问（普通引用链接不生成）。
 */

const https = require('https');
const http = require('http');
const zlib = require('zlib');

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

/* ==================== 链接识别与归一化 ==================== */

// 匹配 /n/{id}、/html/share/news/{id} 与 /html/share/news?…&news_id={id}（协议与子域均可省略；查询式整段 query 捕获为第 4 组，路径式 query 为第 5 组）
// 支持双域名：laoyaoba.com 与 ijiwei.com（主站）；第 1 组捕获完整 host，用于保持原域名抓取与展示
const LINK_RE =
  /(?:https?:\/\/)?((?:[a-z0-9-]+\.)*(?:laoyaoba|ijiwei)\.com)\/(?:n\/(\d+)|html\/share\/news\/(\d+)|html\/share\/news\?([^\s"'<>，。；]*))(?:\?([^\s"'<>，。；]*)?)?/gi;

/**
 * 从任意混合文本中提取文章链接（忽略标题等非链接文字），并归一化。
 *
 * 抓取地址规则：
 * - /n/{id} 链接 → 转为分享页 …/html/share/news/{id} 抓取（/n/ 页面为前端渲染空壳）；
 * - /html/share/news/{id}?…&sign=… 链接 → 保留原 query 抓取。
 *   后台「未发布文章（草稿箱）的预览分享链接」必须携带 sign 才能访问（否则提示“该页面不存在”），
 *   因此不能丢弃原始 query；此类链接同时标记 draft=true（显示层不归一化为 /n/）。
 *
 * @param {string} text 用户输入（可含标题、说明文字、若干链接）
 * @returns {Array<{id:string, raw:string, normalized:string, fetchUrl:string, draft:boolean}>} 按 id 去重，保持出现顺序
 */
function extractUrls(text) {
  const out = [];
  const seen = new Set();
  if (!text) return out;
  const re = new RegExp(LINK_RE.source, 'gi');
  let m;
  while ((m = re.exec(String(text))) !== null) {
    // 查询式分享链接（/html/share/news?…&news_id=123）的 id 在 query 参数中
    const id = m[2] || m[3] || (m[4] ? ((m[4].match(/[?&]?news_id=(\d+)/) || [])[1] || null) : null);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    // 路径式与查询式分享页均保留原 query 抓取（sign 等参数不可丢失）
    const isShare = !m[2];
    const query = m[4] ? '?' + m[4] : (m[5] ? '?' + m[5] : '');
    // 保持原域名：laoyaoba.com 与 ijiwei.com 为同一 CMS，分享页结构一致；子域统一归一化为 www.
    const base = wwwBaseFor(m[1]);
    const normalized = `https://www.${base}/n/${id}`;
    const fetchUrl = isShare
      ? `https://www.${base}/html/share/news/${id}${query}`
      : `https://www.${base}/html/share/news/${id}`;
    const draft = isShare && /[?&]sign=/.test(query);
    out.push({ id, raw: m[0], normalized, fetchUrl, draft, base });
  }
  return out;
}

/** 由匹配到的 host 推导基础域名（laoyaoba.com / ijiwei.com），子域统一归一化为 www. */
function wwwBaseFor(host) {
  return /ijiwei\.com/i.test(String(host || '')) ? 'ijiwei.com' : 'laoyaoba.com';
}

/**
 * 将任意受支持的链接归一化为 {id, fetchUrl}
 * 单链接版本（供单条处理与校验）
 */
function normalizeOne(rawUrl) {
  const list = extractUrls(rawUrl);
  if (!list.length) return null;
  return { id: list[0].id, fetchUrl: list[0].fetchUrl, normalized: list[0].normalized, base: list[0].base };
}

/* ==================== HTTP 抓取 ==================== */

// keep-alive 连接池：同一批抓取均为同一目标站点，复用 TLS 连接避免反复握手
const agentOpts = { keepAlive: true, keepAliveMsecs: 30000, maxSockets: 6, maxFreeSockets: 4 };
const httpsAgent = new https.Agent({ ...agentOpts });
const httpsAgentInsecure = new https.Agent({ ...agentOpts, rejectUnauthorized: false });
const httpAgent = new http.Agent({ ...agentOpts });

const MAX_BODY = 5 * 1024 * 1024; // 分享页 ~85KB，5MB 上限足够且防止异常页面拖慢

/**
 * GET 一个页面（带瞬时错误自动重试 + 证书降级 + 重定向跟随 + 解压），12s 超时。
 * @returns {Promise<string>} 响应 HTML 文本
 */
function fetchPage(url, redirects = 5) {
  return fetchWithRetry(url, redirects, 2).catch((err) => {
    const msg = String((err && err.message) || '');
    if (/certificate|CERT|SSL|TLS/i.test(msg)) {
      // 企业内网 HTTPS 检查（自签名证书）时降级重试
      return fetchWithRetry(url, redirects, 2, false);
    }
    throw err;
  });
}

function isRetryableError(err) {
  const msg = String((err && err.message) || '');
  return /timeout|timed out|ECONNRESET|ECONNREFUSED|EAI_AGAIN|EPIPE|socket hang up|HTTP 5\d\d/i.test(msg);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 瞬时网络错误自动重试（指数退避：500ms, 1000ms…） */
async function fetchWithRetry(url, redirects, attempts, secure = true) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fetchOnce(url, redirects, secure);
    } catch (err) {
      lastErr = err;
      if (i < attempts - 1 && isRetryableError(err)) {
        await sleep(500 * (i + 1));
        continue;
      }
      break;
    }
  }
  throw lastErr;
}

function fetchOnce(url, redirects, secure) {
  return new Promise((resolve, reject) => {
    if (redirects < 0) return reject(new Error('重定向次数过多'));
    let u;
    try {
      u = new URL(url);
    } catch {
      return reject(new Error('无效的 URL'));
    }
    const isHttp = u.protocol === 'http:';
    const mod = isHttp ? http : https;
    const agent = isHttp
      ? httpAgent
      : (secure ? httpsAgent : httpsAgentInsecure);
    const req = mod.get(
      url,
      {
        headers: {
          'User-Agent': UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9',
          'Accept-Encoding': 'gzip, deflate, br',
        },
        timeout: 12000,
        rejectUnauthorized: secure,
        agent,
      },
      (res) => {
        // 重定向
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume();
          const next = new URL(res.headers.location, u).toString();
          return resolve(fetchPage(next, redirects - 1));
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode}`));
        }
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
          size += c.length;
          if (size > MAX_BODY) {
            req.destroy();
            reject(new Error('页面过大'));
          } else {
            chunks.push(c);
          }
        });
        res.on('end', () => {
          try {
            const buf = Buffer.concat(chunks);
            const enc = (res.headers['content-encoding'] || '').toLowerCase();
            if (enc === 'gzip') return resolve(zlib.gunzipSync(buf).toString('utf8'));
            if (enc === 'deflate') return resolve(zlib.inflateSync(buf).toString('utf8'));
            if (enc === 'br') return resolve(zlib.brotliDecompressSync(buf).toString('utf8'));
            resolve(buf.toString('utf8'));
          } catch (e) {
            reject(new Error('响应解压失败: ' + e.message));
          }
        });
        res.on('error', reject);
      }
    );
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('请求超时'));
    });
    req.on('error', reject);
  });
}

/* ==================== HTML 解析 ==================== */

/** HTML 实体解码 */
function decodeEntities(s) {
  const NAMED = {
    nbsp: ' ',
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    ldquo: '\u201C',
    rdquo: '\u201D',
    lsquo: '\u2018',
    rsquo: '\u2019',
    mdash: '\u2014',
    ndash: '\u2013',
    hellip: '\u2026',
    middot: '\u00B7',
    copy: '\u00A9',
    times: '\u00D7',
  };
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      try {
        return String.fromCodePoint(parseInt(h, 16));
      } catch {
        return '';
      }
    })
    .replace(/&#(\d+);/g, (_, d) => {
      try {
        return String.fromCodePoint(parseInt(d, 10));
      } catch {
        return '';
      }
    })
    .replace(/&([a-z]+);/gi, (_, n) => (NAMED[n.toLowerCase()] !== undefined ? NAMED[n.toLowerCase()] : n));
}

/**
 * 段落 HTML → 纯文本（保留超链接为 [文字](href) 标记）：
 * - <a href="X">T</a> → [T](X)（复制时还原为可点击 <a>）
 * - 图片链接 <a><img></a> → 保留图片本体
 * - <strong>/<b> 内容包 **…**（与原工具一致，复制时再还原为 <b>）
 * - <br> → \n；其余标签去除；实体解码
 */
function paraToText(pHtml, baseHost) {
  const wwwBase = `https://www.${wwwBaseFor(baseHost)}`;
  let s = pHtml
    // 先处理超链接（可能嵌套 strong/span）
    .replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (m0, attrs, inner) => {
      if (/<img/i.test(inner)) return inner; // 图片链接：保留图片，由图片分支处理
      const hm = attrs.match(/\bhref\s*=\s*(['"])(.*?)\1/i);
      let href = hm ? hm[2].trim() : '';
      const text = inner.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() || href;
      if (!href || href.startsWith('#')) return text; // 锚点/空链接 → 纯文字
      if (/^\/\//.test(href)) href = 'https:' + href;
      else if (/^\//.test(href)) href = wwwBase + href;
      else if (!/^(https?:|mailto:|tel:)/i.test(href)) return text; // 异常协议 → 纯文字
      return `[${text}](${href})`;
    })
    // 内联样式加粗（<span style="font-weight:bold"> 等）：转为 ** 标记，与 strong/b 一致
    .replace(/<span\b[^>]*font-weight\s*:\s*(?:bold|bolder|[7-9]00)[^>]*>([\s\S]*?)<\/span>/gi, '**$1**')
    .replace(/<(strong|b)(\s[^>]*)?>/gi, '**')
    .replace(/<\/(strong|b)>/gi, '**')
    .replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<[^>]+>/g, '');
  return decodeEntities(s).replace(/\u00A0/g, ' ');
}

/** img src 补全与归一化（http→https，与原工具输出一致） */
function normalizeImgSrc(src, baseHost) {
  if (!src) return null;
  let s = String(src).trim();
  if (!s || s.startsWith('data:')) return null;
  // 过滤图标/头像/隐藏分享图等非正文图
  if (/view-icon|avatar|\/static\/share\/image\/tupian\.jpg/i.test(s)) return null;
  if (s.startsWith('//')) s = 'https:' + s;
  else if (s.startsWith('/')) s = `https://www.${wwwBaseFor(baseHost)}` + s;
  s = s.replace(/^http:\/\//i, 'https://');
  // 仅保留站内图片域名（两主域及其子域）
  if (!/^https:\/\/(?:[a-z0-9-]+\.)*(?:laoyaoba|ijiwei)\.com\//i.test(s)) return null;
  return s;
}

/** 提取 <img …> 的 src 属性值 */
function getImgSrc(imgTag) {
  const m = imgTag.match(/\bsrc\s*=\s*(['"])(.*?)\1/i);
  return m ? m[2] : null;
}

/** 该 <img> 是否为隐藏元素（style 含 visibility:hidden / display:none） */
function isHiddenImg(imgTag) {
  const m = imgTag.match(/\bstyle\s*=\s*(['"])(.*?)\1/i);
  const st = m ? m[2] : '';
  return /visibility\s*:\s*hidden|display\s*:\s*none/i.test(st);
}

/** 提取标题：优先 <p class="title">，退回 og:title，再退回 <title> */
function extractTitle(html, baseHost) {
  let m =
    html.match(/<p[^>]*class\s*=\s*(['"])title\1[^>]*>([\s\S]*?)<\/p>/i) ||
    html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  if (m) {
    const t = decodeEntities(paraToText(m[2] !== undefined ? m[2] : m[1], baseHost)).trim();
    if (t) return t;
  }
  m = html.match(/<meta[^>]*property=['"]og:title['"][^>]*content=['"]([^'"]*)['"]/i) ||
      html.match(/<meta[^>]*content=['"]([^'"]*)['"][^>]*property=['"]og:title['"]/i);
  if (m && m[1].trim()) return decodeEntities(m[1]).trim();
  m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (m) {
    const t = decodeEntities(m[1]).replace(/\s*[-_|]\s*爱集微.*$/, '').trim();
    if (t) return t;
  }
  return '';
}

/**
 * 提取转载来源标识：页面字段 <div class="zebian">来源：XXX</div>
 * - 仅当字段以「来源：」开头时视为转载来源（「作者：」等不算）；
 * - 无该字段或前缀不符时返回 ''（原创/未标注）。
 */
function extractSource(html, baseHost) {
  const m = html.match(/<div[^>]*class\s*=\s*(['"])[^'"]*\bzebian\b[^'"]*\1[^>]*>([\s\S]*?)<\/div>/i);
  if (!m) return '';
  const text = decodeEntities(paraToText(m[2], baseHost)).replace(/\s+/g, ' ').trim();
  const sm = text.match(/^(?:来源|來源)\s*[：:]\s*(.+)$/);
  return sm ? sm[1].trim() : '';
}

/** 提取正文（div#zw → 表格保留行列结构，其余逐 <p>/<h1-6> 解析为 text / image 项） */
function extractBody(html, baseHost) {
  const start = html.search(/id\s*=\s*(['"])zw\1/i);
  if (start < 0) return [];
  const openEnd = html.indexOf('>', start);
  if (openEnd < 0) return [];
  const rest = html.slice(openEnd + 1);
  // zw 边界：div 平衡计数（zw 内可能存在嵌套 div，取第一个 </div> 会截断正文）
  let depth = 1;
  let body = rest;
  const divRe = /<\/?div\b[^>]*>/gi;
  let dm;
  while ((dm = divRe.exec(rest)) !== null) {
    if (/^<\/div/i.test(dm[0])) depth--; else depth++;
    if (depth === 0) {
      body = rest.slice(0, dm.index);
      break;
    }
  }

  const content = [];
  // 按表格切分：表格解析为 table 项（保留行列），表格之外按 <p> 解析
  const tableRe = /<table\b[\s\S]*?<\/table>/gi;
  let last = 0;
  let tm;
  while ((tm = tableRe.exec(body)) !== null) {
    parseTextSegments(body.slice(last, tm.index), content, baseHost);
    const tbl = parseTable(tm[0], baseHost);
    if (tbl) content.push(tbl);
    last = tm.index + tm[0].length;
  }
  parseTextSegments(body.slice(last), content, baseHost);
  return content;
}

/* ==================== 报名类链接二维码 ==================== */

// 报名/申报类链接文字关键词：链接文字命中才生成二维码（避免普通引用链接误加）
const QR_LINK_RE =
  /\[([^\]]*(?:报名|申报|入口|注册|登记|投票|评选|申请|参会|购票|预约|征集|回执|签到)[^\]]*)\]\(([^)\s]+)\)/g;

/** 报名类链接 → 二维码图 URL（200x200 PNG，在线生成，发布时随图床抓取） */
function qrUrlFor(href) {
  return 'https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=' + encodeURIComponent(href);
}

/** 扫描段落文本中的报名类链接，在其后追加 200x200 二维码图项（链接文字下方供读者扫码） */
function appendActionQr(text, content) {
  const re = new RegExp(QR_LINK_RE.source, 'g');
  let m;
  while ((m = re.exec(String(text))) !== null) {
    content.push({ type: 'image', imageUrl: qrUrlFor(m[2]), qr: true });
  }
}

/**
 * 解析一段 HTML 中的 <p>/<h1-6> 段落及块间游离文本为 text / image 项
 * - <h1>-<h6> 小标题整段按加粗处理（** 标记，复制时还原为 <strong>）；
 * - <p style="font-weight:bold"> 段落同样整段加粗；
 * - 嵌套 <p> 异常结构（如 <p><p>…</p>正文</p>）中未被包裹的游离正文也能解析，
 *   避免首段丢失；
 * - 图片被 <strong>/<b> 包裹（如 <strong><img></strong>）时，加粗标记残留为
 *   仅含 ** 的文本项，予以丢弃，避免正文出现裸星号。
 */
function parseTextSegments(fragment, content, baseHost) {
  // 段落/标题切分：块级元素按出现顺序匹配（img 与表格已在外层处理）
  const blockRe = /<(p|h[1-6])\b([^>]*)>([\s\S]*?)<\/\1>/gi;

  /** 处理一段原始 HTML：按图片切分，文本部分清洗后入列 */
  const pushChunk = (chunk, forceBold) => {
    // 按图片标签切分，保持图文出现顺序（图前文字 → 图 → 图后文字）
    const parts = String(chunk || '').split(/(<img\b[^>]*>)/i);
    let textBuf = '';
    const flush = () => {
      if (textBuf.trim()) {
        let t = paraToText(textBuf, baseHost).replace(/\n{2,}/g, '\n').trim();
        // 移除编辑署名标记「（校对人/XXX）」「（校对/XXX）」「（校对：XXX）」等（不应随正文发布）
        t = t.replace(/[（(]\s*校对(?:人)?\s*[/／：:][^）)]*[）)]/g, '').replace(/\n{2,}/g, '\n').trim();
        // 整段仅为校对署名（无括号，如「校对：赵月」）也移除
        if (/^校对(?:人)?\s*[/／：:]/.test(t) && t.length <= 40) t = '';
        // 压缩连续空白（原文 &nbsp; 图注空格等）为单个空格，避免发布后出现多余空格
        t = t.replace(/[ \u00A0]{2,}/g, ' ').trim();
        // 仅由 ** 标记/空白组成的残留（如 <strong><img></strong> 中图片两侧的 **）：丢弃
        if (t && !/[^\s*]/.test(t)) t = '';
        // 标题/段落级加粗：逐行包 ** 标记（format 阶段转 <strong>）；已含 ** 标记（内联加粗）时不叠加
        if (forceBold && t && !t.includes('**')) {
          t = t.split('\n').map((l) => (l.trim() ? `**${l.trim()}**` : l)).join('\n');
        }
        if (t) {
          content.push({ type: 'text', text: t });
          // 报名/申报类超链接：段落后追加 200x200 二维码图
          appendActionQr(t, content);
        }
      }
      textBuf = '';
    };
    for (const part of parts) {
      if (!part) continue;
      if (/^<img\b/i.test(part)) {
        flush();
        if (!isHiddenImg(part)) {
          const src = normalizeImgSrc(getImgSrc(part), baseHost);
          if (src) content.push({ type: 'image', imageUrl: src });
        }
      } else {
        textBuf += part;
      }
    }
    flush();
  };

  let bm;
  let last = 0;
  while ((bm = blockRe.exec(fragment)) !== null) {
    // 块级元素之间的游离文本（嵌套 <p> 等异常结构中的裸正文）：按普通文本解析
    if (bm.index > last) pushChunk(fragment.slice(last, bm.index), false);
    const tag = bm[1].toLowerCase();
    // <h1>-<h6> 标题默认加粗；<p style="font-weight:bold"> 段落同样整段加粗
    const forceBold =
      /^h[1-6]$/.test(tag) ||
      /\bfont-weight\s*:\s*(?:bold|bolder|[7-9]00)\b/i.test(bm[2] || '');
    pushChunk(bm[3], forceBold);
    last = bm.index + bm[0].length;
  }
  if (last < fragment.length) pushChunk(fragment.slice(last), false);
}

/** 解析 <table> 为 {type:'table', rows:[[{text,th,span},...],...]}（保留表头与合并单元格属性） */
function parseTable(tableHtml, baseHost) {
  const rows = [];
  const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let trm;
  while ((trm = trRe.exec(tableHtml)) !== null) {
    const cells = [];
    const cellRe = /<(th|td)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
    let cm;
    while ((cm = cellRe.exec(trm[1])) !== null) {
      const attrs = cm[2] || '';
      const span = [];
      const cs = attrs.match(/\bcolspan\s*=\s*['"]?(\d+)/i);
      const rs = attrs.match(/\browspan\s*=\s*['"]?(\d+)/i);
      if (cs && cs[1] !== '1') span.push(`colspan="${cs[1]}"`);
      if (rs && rs[1] !== '1') span.push(`rowspan="${rs[1]}"`);
      // 单元格内部（可能含 <p>/<br>/<a>/<strong>）：链接保留为 [T](X)，换行折叠为空格
      const text = paraToText(cm[3], baseHost).replace(/\n+/g, ' ').replace(/\s{2,}/g, ' ').trim();
      cells.push({ text, th: /^th$/i.test(cm[1]), span: span.join(' ') });
    }
    if (cells.length && cells.some((c) => c.text)) rows.push(cells);
  }
  return rows.length ? { type: 'table', rows } : null;
}

/* ==================== 外币金额换算 ==================== */

// 货币关键词 → ISO 代码
const CURRENCY_CODES = {
  美元: 'USD', 日元: 'JPY', 泰铢: 'THB', 欧元: 'EUR', 英镑: 'GBP', 韩元: 'KRW',
  港币: 'HKD', 港元: 'HKD', 新加坡元: 'SGD', 新台币: 'TWD', 澳元: 'AUD',
  加元: 'CAD', 瑞士法郎: 'CHF', 卢布: 'RUB', 卢比: 'INR', 林吉特: 'MYR',
  越南盾: 'VND', 印尼盾: 'IDR', 菲律宾比索: 'PHP',
};
const CUR_ALT = Object.keys(CURRENCY_CODES).join('|');

// 金额正则（整组）：数字 + 量词 +（可选）"元"字 + 货币 +（可选）紧跟的折算括号
// - 支持「4亿美元」「1000万元新台币」「1000元新台币」等写法（量词与货币间可有"元"）
// - 括号内含「美元/美金」且无「人民币」→ 在括号内追加人民币折算（按原始币种汇率）
// - 括号内已含「人民币」→ 原样保留
// - 「约合」紧跟金额（原文已写换算）→ 跳过
const AMOUNT_RE = new RegExp(
  `(\\d[\\d,]*(?:\\.\\d+)?)\\s*(亿|千万|万|千)?\\s*(?:元)?\\s*(${CUR_ALT})(?!\\s*约合)(\\s*[（(][^（）()]{0,120}[）)])?`,
  'g'
);

const fmtNum2 = (v) => String(Math.round(v * 100) / 100);

/** 人民币金额格式化（独立标注）：亿元 / 万元 / 元 */
function fmtRMB(v) {
  if (v >= 1e8) return fmtNum2(v / 1e8) + '亿元';
  if (v >= 1e4) return fmtNum2(v / 1e4) + '万元';
  return fmtNum2(v) + '元';
}

/** 人民币金额格式化（括号内追加）：约合人民币96.72亿元 */
function fmtRMBGroup(v) {
  if (v >= 1e8) return '人民币' + fmtNum2(v / 1e8) + '亿元';
  if (v >= 1e4) return '人民币' + fmtNum2(v / 1e4) + '万元';
  return '人民币' + fmtNum2(v) + '元';
}

/**
 * 在文本中为外币金额追加人民币换算：
 * 1. 无括号：金额后加「（约合X亿元人民币）」
 * 2. 括号内已有美元折算（无人民币）：括号内末尾追加「，约合人民币X亿元」（按原始币种汇率）
 * 3. 括号内已有人民币折算：原样保留
 */
// 内置兜底汇率（1 单位外币 ≈ X 人民币，实时获取失败时使用）
const FALLBACK_USD_CNY = 7.12;
const FALLBACK_PER_USD = {
  USD: 1, JPY: 150, THB: 34, EUR: 0.92, GBP: 0.79, KRW: 1350, HKD: 7.8,
  SGD: 1.34, TWD: 32, AUD: 1.5, CAD: 1.36, CHF: 0.88, RUB: 92, INR: 83,
  MYR: 4.7, VND: 24500, IDR: 15800, PHP: 56,
};

let ratesCache = null; // { map: {ISO: 每单位外币兑人民币}, ts }

/** 获取汇率（外币 ISO → 每单位兑人民币），12h 缓存；失败用内置兜底汇率 */
async function getRates() {
  if (ratesCache && Date.now() - ratesCache.ts < 12 * 3600 * 1000) return ratesCache.map;
  const endpoints = [
    'https://open.er-api.com/v6/latest/USD',
    'https://api.exchangerate-api.com/v4/latest/USD',
  ];
  for (const ep of endpoints) {
    try {
      const data = JSON.parse(await fetchPage(ep, 3));
      const rates = data && data.rates;
      if (rates && rates.CNY) {
        const map = {};
        for (const [cn, code] of Object.entries(CURRENCY_CODES)) {
          if (rates[code]) map[code] = rates.CNY / rates[code];
        }
        if (Object.keys(map).length) {
          ratesCache = { map, ts: Date.now() };
          return map;
        }
      }
    } catch (_) {
      /* 尝试下一个汇率源 */
    }
  }
  const map = {};
  for (const [cn, code] of Object.entries(CURRENCY_CODES)) {
    map[code] = FALLBACK_USD_CNY / (FALLBACK_PER_USD[code] || 1);
  }
  ratesCache = { map, ts: Date.now() - 6 * 3600 * 1000 }; // 半个 TTL，尽快重试实时源
  return map;
}

function convertCurrency(text, rates) {
  return String(text).replace(AMOUNT_RE, (m, numStr, mult, cur, paren) => {
    const code = CURRENCY_CODES[cur];
    const rate = rates[code];
    if (!rate) return m;
    const multNum = mult === '亿' ? 1e8 : mult === '千万' ? 1e7 : mult === '万' ? 1e4 : mult === '千' ? 1e3 : 1;
    const num = parseFloat(numStr.replace(/,/g, ''));
    const cny = num * multNum * rate; // 按原始币种汇率折算人民币
    if (!isFinite(cny) || cny <= 0) return m;

    if (paren) {
      const hasUSD = /美元|美金/.test(paren);
      const hasCNY = /人民币/.test(paren);
      if (hasCNY) return m; // 已有人民币折算，不重复
      if (hasUSD) {
        // 括号内已有美元折算 → 括号内追加人民币折算
        return m.slice(0, m.length - 1) + '，约合' + fmtRMBGroup(cny) + m.slice(-1);
      }
      // 非折算括号（如内容注解）：金额后正常追加
      return m.slice(0, m.length - paren.length) + '（约合' + fmtRMB(cny) + '人民币）' + paren;
    }
    return m + '（约合' + fmtRMB(cny) + '人民币）';
  });
}

/* ==================== 对外接口 ==================== */

/**
 * 抓取并解析一篇文章
 * @param {string} rawUrlOrId 任意形式链接（/n/、share 链接带 query、无协议头）或纯数字 id
 * @returns {Promise<{url:string, normalizedUrl:string, title:string, content:Array, error?:string}>}
 */
async function fetchArticle(rawUrlOrId) {
  let id;
  let fetchUrl;
  if (/^\d+$/.test(String(rawUrlOrId).trim())) {
    id = String(rawUrlOrId).trim();
    fetchUrl = `https://www.laoyaoba.com/html/share/news/${id}`;
  } else {
    const n = normalizeOne(String(rawUrlOrId));
    if (!n) {
      return {
        url: String(rawUrlOrId),
        normalizedUrl: '',
        title: '',
        content: [],
        error: '无法识别的链接（仅支持目标网站文章链接）',
      };
    }
    id = n.id;
    fetchUrl = n.fetchUrl;
  }
  const base = wwwBaseFor(fetchUrl);
  const normalizedUrl = `https://www.${base}/n/${id}`;
  try {
    let html = await fetchPage(fetchUrl);
    // 未发布文章的预览页需 sign；若首抓失败且当前无 query，尝试无参再试（反之亦然）
    if ((html.length < 2000 && !/id\s*=\s*(['"])zw\1/i.test(html)) && fetchUrl.includes('?')) {
      const fallback = fetchUrl.split('?')[0];
      const retry = await fetchPage(fallback).catch(() => '');
      if (retry && /id\s*=\s*(['"])zw\1/i.test(retry)) html = retry;
    }
    if (!html || html.length < 500) throw new Error('页面内容为空');
    const title = extractTitle(html, base);
    if (!title) throw new Error('未找到文章标题（文章可能已被删除或不存在）');
    const content = extractBody(html, base);
    if (!content.length) {
      if (/该页面不存在/.test(html)) {
        throw new Error('文章不存在或未发布：预览链接需包含完整 sign 参数');
      }
      throw new Error('未解析到正文内容');
    }
    const source = extractSource(html, base);
    // 外币金额换算：为美元/日元/泰铢等金额追加「（约合XXX元人民币）」（汇率获取失败不影响抓取）
    try {
      const rates = await getRates();
      for (const item of content) {
        if (item.type === 'text') {
          item.text = convertCurrency(item.text, rates);
        } else if (item.type === 'table' && item.rows) {
          for (const row of item.rows) {
            for (const cell of row) cell.text = convertCurrency(cell.text, rates);
          }
        }
      }
    } catch (_) {
      /* 换算失败不影响正文 */
    }
    return { url: normalizedUrl, normalizedUrl, title, content, source };
  } catch (e) {
    return {
      url: normalizedUrl,
      normalizedUrl,
      title: '',
      content: [],
      error: e.message || '抓取失败',
    };
  }
}

/** 批量抓取（并发 3，同一文章自动去重只抓一次），onDone(result) 在每条完成时回调 */
async function fetchArticles(urls, onDone) {
  const list = (urls || []).map(String);
  // 防御性去重：相同文章 id 只抓一次，结果回填到所有对应位置。
  // 注意：去重仅按 id，实际抓取必须使用原始链接（草稿箱文章的 sign 参数不可丢失）。
  const posById = new Map();
  const repUrl = new Map(); // key -> 该组首次出现的原始链接（保留 sign）
  const uniqIds = [];
  list.forEach((u, i) => {
    const m = u.match(/html\/share\/news\/(\d+)/) || u.match(/\/n\/(\d+)/) || u.match(/news_id=(\d+)/);
    const key = m ? m[1] : u;
    if (!posById.has(key)) {
      posById.set(key, []);
      uniqIds.push(key);
      repUrl.set(key, u);
    }
    posById.get(key).push(i);
  });

  const results = new Array(list.length);
  let cursor = 0;
  let done = 0;

  async function worker() {
    while (cursor < uniqIds.length) {
      const k = cursor++;
      const id = uniqIds[k];
      const r = await fetchArticle(repUrl.get(id)); // 用原始链接抓取（含 sign）
      done++;
      for (const pos of posById.get(id)) {
        results[pos] = r;
        if (onDone) onDone(r, pos, done, list.length);
      }
    }
  }
  const workers = [];
  for (let k = 0; k < Math.min(3, uniqIds.length); k++) workers.push(worker());
  await Promise.all(workers);
  return results;
}

module.exports = { extractUrls, normalizeOne, fetchPage, fetchArticle, fetchArticles, extractTitle, extractBody, extractSource, getRates, convertCurrency };
