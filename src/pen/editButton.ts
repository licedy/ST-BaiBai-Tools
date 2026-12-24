import { penIconSvg } from '@pen/penIcon';
import { openPen, openPenSettings, ui } from '@pen/state/ui';
import { getContext } from '@pen/st/context';
import { openFloorInPen } from '@pen/st/openFloor';

const ACTION_CLASS = 'bby-message-rewrite-action';
const EXTRA_BTN_CLASS = 'bby-extra-mes-rewrite-btn';
const STYLE_ID = 'bby-message-rewrite-action-style';
const BOTTOM_CONTAINER_SELECTOR = '.bai-bai-toolkit-message-edit-bottom-actions';

function ensureStyle(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
#chat .${ACTION_CLASS},
#chat .${EXTRA_BTN_CLASS} {
  color: var(--SmartThemeQuoteColor);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
#chat .${ACTION_CLASS}:hover,
#chat .${EXTRA_BTN_CLASS}:hover {
  opacity: 1;
}
`;
  document.head.append(style);
}

/**
 * 快捷唤起柏宝砚（悬浮球 / 功能面板快捷按钮）：
 * 1. 若当前正在编辑某层楼（#curEditTextarea），直接载入当前编辑框文本；
 * 2. 若上次已打开过当前聊天的某层楼，重新同步该层最新内容并打开；
 * 3. 否则优先打开当前聊天的最新一条 AI 回复楼层（无 AI 楼层则取最新楼层）；
 * 4. 若当前尚未进入任何聊天，则直接打开柏宝砚设置页（方便先配副 API / 审读规则）。
 */
export function openQuickPenEntry(): void {
  const activeEditor = document.querySelector<HTMLTextAreaElement>('#chat #curEditTextarea');
  if (activeEditor) {
    const mesEl = activeEditor.closest<HTMLElement>('.mes');
    const floor = Number(mesEl?.getAttribute('mesid'));
    const context = getContext();
    const chatMessage = context?.chat?.[floor];
    if (Number.isInteger(floor) && chatMessage) {
      openPen(
        activeEditor.value,
        floor,
        mesEl?.querySelector<HTMLElement>('.name_text')?.textContent?.trim() || chatMessage.name,
        context?.getCurrentChatId?.() ?? '',
      );
      return;
    }
  }

  const context = getContext();
  const chatId = context?.getCurrentChatId?.() ?? '';
  const chat = Array.isArray(context?.chat) ? context.chat : [];

  if (chatId && chat.length > 0) {
    if (ui.floor != null && ui.chatId === chatId && chat[ui.floor]) {
      if (openFloorInPen(ui.floor)) return;
    }
    for (let i = chat.length - 1; i >= 0; i -= 1) {
      const msg = chat[i];
      if (msg && !msg.is_user && typeof msg.mes === 'string' && msg.mes.trim()) {
        if (openFloorInPen(i)) return;
      }
    }
    for (let i = chat.length - 1; i >= 0; i -= 1) {
      const msg = chat[i];
      if (msg && typeof msg.mes === 'string') {
        if (openFloorInPen(i)) return;
      }
    }
  }

  openPenSettings();
}

function createEditBarAction(kind: 'top' | 'bottom'): HTMLDivElement {
  const button = document.createElement('div');
  button.className = `menu_button ${ACTION_CLASS}`;
  button.innerHTML = penIconSvg(15);
  button.dataset.bbyPlacement = kind;
  button.title = '柏宝砚：AI 改写 / 全文逐段审读';
  button.setAttribute('role', 'button');
  button.setAttribute('tabindex', '0');

  const activate = () => {
    const editor = button.closest('.mes')?.querySelector<HTMLTextAreaElement>('#curEditTextarea');
    const message = button.closest<HTMLElement>('.mes');
    const floor = Number(message?.getAttribute('mesid'));
    const context = getContext();
    const chatMessage = context?.chat?.[floor];
    if (!editor || !Number.isInteger(floor) || !chatMessage) {
      toastr?.warning?.('请先选择一条有效楼层', '柏宝砚');
      return;
    }
    openPen(
      editor.value,
      floor,
      message?.querySelector<HTMLElement>('.name_text')?.textContent?.trim() || chatMessage.name,
      context?.getCurrentChatId?.() ?? '',
    );
  };

  button.addEventListener('click', activate);
  button.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      activate();
    }
  });
  return button;
}

function createExtraMesAction(): HTMLDivElement {
  const button = document.createElement('div');
  button.className = `mes_button ${EXTRA_BTN_CLASS} interactable`;
  button.innerHTML = penIconSvg(15);
  button.title = '柏宝砚：AI 改写 / 全文逐段审读';
  button.setAttribute('role', 'button');
  button.setAttribute('tabindex', '0');

  const activate = (event: Event) => {
    event.stopPropagation();
    const message = button.closest<HTMLElement>('.mes');
    const floor = Number(message?.getAttribute('mesid'));
    if (!Number.isInteger(floor) || floor < 0) return;
    const editor = message?.querySelector<HTMLTextAreaElement>('#curEditTextarea');
    if (editor) {
      const context = getContext();
      const chatMessage = context?.chat?.[floor];
      if (chatMessage) {
        openPen(
          editor.value,
          floor,
          message?.querySelector<HTMLElement>('.name_text')?.textContent?.trim() || chatMessage.name,
          context?.getCurrentChatId?.() ?? '',
        );
        return;
      }
    }
    if (!openFloorInPen(floor)) {
      toastr?.warning?.('无法打开当前楼层', '柏宝砚');
    }
  };

  button.addEventListener('click', activate);
  button.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      activate(event);
    }
  });
  return button;
}

function ensureEditBarButton(container: Element, kind: 'top' | 'bottom'): void {
  if (container.querySelector(`.${ACTION_CLASS}[data-bby-placement="${kind}"]`)) return;
  const button = createEditBarAction(kind);
  container.insertBefore(button, container.firstElementChild);
}

function ensureExtraMesButtonOnMessage(mesEl: Element | null): void {
  if (!(mesEl instanceof HTMLElement)) return;
  const extraContainer = mesEl.querySelector('.extraMesButtons');
  if (!extraContainer || extraContainer.querySelector(`.${EXTRA_BTN_CLASS}`)) return;
  extraContainer.prepend(createExtraMesAction());
}

function syncEditBarButtons(): void {
  const editor = document.querySelector<HTMLTextAreaElement>('#chat #curEditTextarea');
  document.querySelectorAll(`#chat .${ACTION_CLASS}`).forEach(button => {
    if (!editor || button.closest('.mes') !== editor.closest('.mes')) button.remove();
  });
  if (!editor) return;

  const message = editor.closest('.mes');
  const floor = Number(message?.getAttribute('mesid'));
  const chatMessage = getContext()?.chat?.[floor];
  if (!chatMessage) return;
  const top = message?.querySelector('.mes_edit_buttons');
  if (top) ensureEditBarButton(top, 'top');

  const bottom = message?.querySelector(BOTTOM_CONTAINER_SELECTOR);
  if (bottom) ensureEditBarButton(bottom, 'bottom');
}

let observer: MutationObserver | null = null;
let retryTimer = 0;
let lazyTriggerCleanups: Array<() => void> = [];

function bindLazyExtraMesTriggers(chat: HTMLElement): void {
  // 按需在用户悬停或点开某层楼的「...」操作栏时才注入毛笔图标，平时千层长聊天 0 额外节点开销
  const onInteract = (event: Event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const mes = target.closest('#chat .mes');
    if (mes) ensureExtraMesButtonOnMessage(mes);
  };
  chat.addEventListener('pointerover', onInteract, { passive: true });
  chat.addEventListener('pointerdown', onInteract, { passive: true });
  chat.addEventListener('focusin', onInteract);
  lazyTriggerCleanups = [
    () => chat.removeEventListener('pointerover', onInteract),
    () => chat.removeEventListener('pointerdown', onInteract),
    () => chat.removeEventListener('focusin', onInteract),
  ];
}

export function bindEditButtons(): void {
  if (observer || retryTimer) return;
  ensureStyle();
  const install = () => {
    const chat = document.querySelector<HTMLElement>('#chat');
    if (!chat) return false;
    let frame = 0;
    observer = new MutationObserver(() => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        syncEditBarButtons();
      });
    });
    observer.observe(chat, { childList: true, subtree: true, attributes: true });
    bindLazyExtraMesTriggers(chat);
    syncEditBarButtons();
    return true;
  };

  if (install()) return;
  retryTimer = window.setInterval(() => {
    if (!install()) return;
    window.clearInterval(retryTimer);
    retryTimer = 0;
  }, 500);
}

/** 关闭柏宝砚功能时彻底卸载观察器、事件、样式与所有已插入按钮 */
export function unbindEditButtons(): void {
  observer?.disconnect();
  observer = null;
  window.clearInterval(retryTimer);
  retryTimer = 0;
  for (const fn of lazyTriggerCleanups) fn();
  lazyTriggerCleanups = [];
  document.querySelectorAll(`.${ACTION_CLASS}, .${EXTRA_BTN_CLASS}`).forEach(button => button.remove());
  document.getElementById(STYLE_ID)?.remove();
}
