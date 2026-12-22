'use strict';
/**
 * main.js — Electron 主进程
 * - 创建桌面窗口（Mac / Windows 通用）
 * - IPC：链接识别、文章抓取（并发 3、逐条推送进度）、富文本剪贴板写入
 */

const { app, BrowserWindow, ipcMain, clipboard, shell } = require('electron');
const path = require('path');
const { fetchArticles } = require('./scraper');
const { formatPlainText, formatHtml } = require('./format');
const pkg = require('./package.json');

const APP_TITLE = `${pkg.productName} v${pkg.version}`;
app.setName(pkg.productName);

// 兼容受限环境（企业管控/虚拟化）：本应用仅加载本地页面，关闭 Chromium 多进程沙盒不影响安全
app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('disable-gpu-sandbox');

let mainWindow = null;

// 单实例锁：重复启动时聚焦已有窗口，避免多实例同时抓取/争抢剪贴板
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  // 未捕获异常兜底：记录日志而不弹出崩溃窗口（抓取失败等已逐条捕获，此处仅防御）
  process.on('uncaughtException', (err) => {
    console.error('[uncaughtException]', err && err.stack ? err.stack : err);
  });

  function createWindow() {
    mainWindow = new BrowserWindow({
      width: 1100,
      height: 840,
      minWidth: 820,
      minHeight: 620,
      title: APP_TITLE,
      backgroundColor: '#FAFAF9',
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false, // preload 需要 require 本地 format.js（构建排版函数）
        spellcheck: false,
      },
    });

    // 保持窗口标题不被页面 title 覆盖
    mainWindow.on('page-title-updated', (e) => e.preventDefault());
    mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

    // 结果里的图片链接允许用户用系统浏览器打开
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
  }

  /* ---------- IPC ---------- */

  // 批量抓取：每完成一条即向渲染进程推送进度事件
  ipcMain.handle('fetch-articles', async (e, urls) => {
    const results = await fetchArticles(urls || [], (result, index, done, total) => {
      if (e.sender && !e.sender.isDestroyed()) {
        e.sender.send('article-progress', { index, result, done, total });
      }
    });
    return results;
  });

  // 富文本复制：同时写入 text/html 与 text/plain，粘贴进后台编辑器保留排版
  ipcMain.handle('copy-rich', (_e, { html, text }) => {
    try {
      clipboard.write({ html: String(html || ''), text: String(text || '') });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  // 纯文本复制（备用）
  ipcMain.handle('copy-text', (_e, text) => {
    clipboard.writeText(String(text || ''));
    return { ok: true };
  });

  /* ---------- 生命周期 ---------- */

  app.whenReady().then(() => {
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
