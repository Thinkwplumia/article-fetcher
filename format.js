'use strict';
/**
 * format.js — 输出排版构建（纯文本 + 富文本 HTML）
 *
 * 复制时输出两种格式：
 * 1. text/plain：先列全部「N. 标题」，空行后逐篇「N. 标题 + 正文段落 + [img]url[/img]」
 * 2. text/html ：先 <p>N. 标题</p> 列表 + <p></p>，再逐篇 <p><b>N. 标题</b></p> + 段落 + <p><img src/></p>
 */

/** 去掉 **加粗** 标记（纯文本用） */
function stripBold(t) {
  return String(t).replace(/\*\*(.+?)\*\*/g, '$1');
}

/** 行内格式：**x** → <strong>x</strong>（后台编辑器白名单），[T](href) → <a> */
function inlineFormat(t) {
  return String(t)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, text, href) => `<a href="${href.replace(/"/g, '%22')}" target="_blank">${text}</a>`);
}

/** 文本转 HTML 段落：行内格式化后按换行拆分为多个 <p> */
function textToParas(t) {
  return inlineFormat(t)
    .split(/\n+/)
    .filter((s) => s.trim())
    .map((s) => `<p>${s.trim()}</p>`)
    .join('');
}

/**
 * 构建纯文本输出
 * 转载文章（source 非空）：来源标识紧接该篇最后一行正文末尾（不另起一行）；
 * 若最后是图片行，则标识单独一行。
 * @param {Array<{title:string, source?:string, content:Array<{type:string,text?:string,imageUrl?:string}>}>} articles
 * @returns {string}
 */
function formatPlainText(articles) {
  const list = (articles || []).filter((a) => a.title);
  const numbered = list.length > 1; // 仅一条资讯时不加编号
  const t = [];
  // 标题汇总（编号与标题之间不加空格）
  list.forEach((a, i) => t.push(numbered ? `${i + 1}.${a.title}` : a.title));
  t.push('');
  // 逐篇内容
  list.forEach((a, idx) => {
    t.push(numbered ? `${idx + 1}.${a.title}` : a.title);
    let lastWasTable = false;
    for (const item of a.content || []) {
      if (item.type === 'text' && item.text && item.text.trim()) {
        t.push(stripBold(item.text.trim()));
        lastWasTable = false;
      } else if (item.type === 'image' && item.imageUrl) {
        t.push(`\n[img]${item.imageUrl}[/img]\n`);
        lastWasTable = false;
      } else if (item.type === 'table' && item.rows && item.rows.length) {
        for (const line of tableToPlainLines(item.rows)) t.push(line);
        lastWasTable = true;
      }
    }
    if (a.source) appendSourcePlain(t, a.source, lastWasTable);
    if (idx < list.length - 1) t.push('');
  });
  return t.join('\n\n');
}

/** 纯文本表格：每行单元格以「 | 」分隔 */
function tableToPlainLines(rows) {
  return (rows || []).map((cells) =>
    (cells || []).map((c) => String(c.text || '').replace(/\n/g, ' ')).join(' | ')
  );
}

/** HTML 表格重建：保留表头 th 与合并单元格属性，单元格内做行内格式化（加粗/链接） */
function buildTableHtml(rows) {
  const trs = (rows || [])
    .map((cells) => {
      const tds = (cells || [])
        .map((c) => {
          const open = c.th ? 'th' : 'td';
          const spanAttr = c.span ? ' ' + c.span : '';
          return `<${open}${spanAttr}>${inlineFormat(c.text || '')}</${open}>`;
        })
        .join('');
      return `<tr>${tds}</tr>`;
    })
    .join('');
  return `<table border="1" cellspacing="0" style="border-collapse:collapse;width:100%"><tbody>${trs}</tbody></table>`;
}

/** 纯文本：把「（来源）」接到最后一行正文末尾；图片行或表格行之后单独成行 */
function appendSourcePlain(t, source, afterTable = false) {
  const tag = `（${source}）`;
  const last = t.length ? String(t[t.length - 1]) : '';
  if (afterTable) {
    t.push(tag); // 表格后不并入表格行
  } else if (last && /\[\/img\]\s*$/.test(last.trimEnd())) {
    t.push(tag); // 图片行后无法同行拼接
  } else if (last) {
    t[t.length - 1] = last.replace(/\s*$/, '') + tag;
  } else {
    t.push(tag);
  }
}

/**
 * 构建富文本 HTML 输出（粘贴至后台富文本编辑器即保留排版）
 * 转载文章（source 非空）：来源标识并入该篇最后一个段落内（不另起一段）；
 * 若内容以图片结尾，则标识单独成段。
 * @param {Array<{title:string, source?:string, content:Array<{type:string,text?:string,imageUrl?:string}>}>} articles
 * @returns {string}
 */
function formatHtml(articles) {
  const list = (articles || []).filter((a) => a.title);
  const numbered = list.length > 1; // 仅一条资讯时不加编号
  const num = (i) => (numbered ? `${i + 1}.` : '');
  const t = [];
  // 标题汇总（编号与标题之间不加空格；不再输出空段 <p></p>，避免后台编辑器转为空行）
  list.forEach((a, i) => t.push(`<p>${num(i)}${a.title}</p>`));
  // 逐篇内容
  list.forEach((a, idx) => {
    t.push(`<p><strong>${num(idx)}${a.title}</strong></p>`);
    for (const item of a.content || []) {
      if (item.type === 'text' && item.text && item.text.trim()) {
        t.push(textToParas(item.text.trim()));
      } else if (item.type === 'image' && item.imageUrl) {
        // HTML 风格 img（非 XHTML 自闭合），兼容后台编辑器解析器（自闭合 /> 会触发其解析 bug）
        // 二维码图（报名类链接）：显式 200x200 尺寸，保证粘贴后扫码可用
        const sizeAttr = item.qr ? ' width="200" height="200"' : '';
        t.push(`<p><img src="${item.imageUrl}"${sizeAttr}></p>`);
      } else if (item.type === 'table' && item.rows && item.rows.length) {
        t.push(buildTableHtml(item.rows));
      }
    }
    if (a.source) appendSourceHtml(t, a.source);
    // 篇与篇之间不再插入空段 <p></p>（后台编辑器会转为空行 <p><br/></p>）
  });
  return t.join('');
}

/** HTML：把「（来源）」并入最后一个段落内部；图片段/表格之后单独成段 */
function appendSourceHtml(t, source) {
  const tag = `（${source}）`;
  const last = t.length ? String(t[t.length - 1]) : '';
  if (last && /<p><img\b[^>]*><\/p>$/.test(last)) {
    t.push(`<p>${tag}</p>`); // 图片段后单独成段
  } else if (last && /<\/p>$/.test(last)) {
    t[t.length - 1] = last.replace(/<\/p>$/, `${tag}</p>`);
  } else if (last && /<p>$/.test(last)) {
    t[t.length - 1] = last + tag + '</p>'; // 写入未闭合的空段落并闭合
  } else {
    t.push(`<p>${tag}</p>`);
  }
}

module.exports = { formatPlainText, formatHtml, stripBold, textToParas };
