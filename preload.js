'use strict';
/**
 * preload.js — 安全桥接：向渲染进程暴露最小 API
 * 注意：extractUrls 为纯文本正则操作，必须同步返回（渲染端同步消费）；
 *       抓取/复制等涉及主进程能力的才走 IPC 异步。
 */

const { contextBridge, ipcRenderer } = require('electron');
const { formatPlainText, formatHtml } = require('./format');
const { extractUrls } = require('./scraper');
const pkg = require('./package.json');

// 单监听器：渲染端重复订阅时替换回调，避免 progress 事件重复触发渲染
let progressCb = null;
ipcRenderer.on('article-progress', (_e, payload) => {
  if (progressCb) {
    try {
      progressCb(payload);
    } catch (_) {
      /* 渲染回调异常不影响主流程 */
    }
  }
});

contextBridge.exposeInMainWorld('api', {
  /** 从混合文本识别文章链接（同步返回 [{id, raw, normalized, fetchUrl}]） */
  extractUrls: (text) => extractUrls(text),

  /** 批量抓取文章 */
  fetchArticles: (urls) => ipcRenderer.invoke('fetch-articles', urls),

  /** 订阅单条抓取完成事件（重复调用时替换旧回调） */
  onArticleProgress: (cb) => {
    progressCb = typeof cb === 'function' ? cb : null;
  },

  /** 富文本复制（text/html + text/plain 双格式） */
  copyRich: (html, text) => ipcRenderer.invoke('copy-rich', { html, text }),

  /** 排版构建（与原工具一致的两种格式） */
  formatPlainText,
  formatHtml,

  /** 是否运行于桌面应用环境 */
  isDesktop: true,

  /** 应用版本号（界面标题旁的版本徽标显示用） */
  appVersion: pkg.version,
});
