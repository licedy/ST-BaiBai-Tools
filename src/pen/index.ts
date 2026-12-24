// 内置纯净二合一版柏宝砚入口：由柏宝箱「柏宝砚（AI 改写与全文逐段审读）」功能开关独立启停。
// 全部样式以内联 <style> 注入 Shadow Root，保持单文件 bundle/index.js 零外部 CSS 依赖。
import App from '@pen/App.vue';
import { initializeAuditHistory } from '@pen/api/auditHistory';
import { startAutoAuditWatcher, stopAutoAuditWatcher } from '@pen/api/autoAudit';
import { initializePenSettings, penSettings } from '@pen/api/settings';
import { initializeSharedChannels } from '@pen/api/sharedChannels';
import { bindEditButtons, openQuickPenEntry, unbindEditButtons } from '@pen/editButton';
import { closePen, ui } from '@pen/state/ui';
import { guardEditableArrowKeys } from '@pen/st/keyboard';
import baseCss from '@pen/styles/base.css?inline';
import componentsCss from '@pen/styles/components.css?inline';
import themeCss from '@pen/styles/theme.css?inline';
import { createApp, watch, type App as VueApp } from 'vue';

const HOST_ID = 'bby-app-host';

let started = false;
let app: VueApp | null = null;

function ensureMounted(): void {
  if (app) return;
  let host = document.getElementById(HOST_ID);
  if (!host) {
    host = document.createElement('div');
    host.id = HOST_ID;
    document.body.appendChild(host);
  }

  host.style.setProperty('display', 'contents', 'important');
  const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  shadow.textContent = '';
  guardEditableArrowKeys(shadow);

  const style = document.createElement('style');
  style.textContent = `${themeCss}\n${baseCss}\n${componentsCss}`;
  shadow.appendChild(style);

  const container = document.createElement('div');
  shadow.appendChild(container);
  app = createApp(App);
  app.mount(container);
}

export function startPen(): void {
  if (started) return;
  started = true;
  bindEditButtons();
  startAutoAuditWatcher();
  void Promise.all([
    initializeSharedChannels(),
    initializePenSettings(),
    initializeAuditHistory(),
  ]).then(syncMount);
}

export function stopPen(): void {
  if (!started) return;
  started = false;
  stopAutoAuditWatcher();
  unbindEditButtons();
  closePen();
  app?.unmount();
  app = null;
  document.getElementById(HOST_ID)?.remove();
}

export function openPenWindow(): void {
  startPen();
  ensureMounted();
  openQuickPenEntry();
}

function syncMount(): void {
  if (started && (ui.open || penSettings.showOrb)) ensureMounted();
}

watch(() => ui.open || penSettings.showOrb, syncMount, { flush: 'sync' });

window.addEventListener('pagehide', () => app?.unmount(), { once: true });
