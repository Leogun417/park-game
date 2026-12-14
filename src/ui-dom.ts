export function $<Node extends HTMLElement = HTMLElement>(selector: string): Node {
  return document.querySelector<Node>(selector)!;
}

export function $$<Node extends HTMLElement = HTMLElement>(selector: string): Node[] {
  return Array.from(document.querySelectorAll<Node>(selector));
}

// Tab 角标：顶部 tabs 与移动端底部导航上的同名徽标一起更新
export function setTabBadge(tab: string, count: number) {
  document.querySelectorAll<HTMLElement>('[data-tab-badge="' + tab + '"]').forEach(el => {
    el.textContent = String(count);
    el.classList.toggle('hidden', count === 0);
  });
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '请求失败';
}

export function formField(form: HTMLFormElement, name: string): HTMLInputElement {
  return form.querySelector<HTMLInputElement>('[name="' + name + '"]')!;
}

export function formatDateTime(timestamp: number): string {
  if (!timestamp) return '-';
  return new Date(timestamp).toLocaleString('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false
  });
}

interface ClickAction {
  selector: string;
  run(control: HTMLButtonElement): void | Promise<void>;
}

export function bindDelegatedClicks(actions: readonly ClickAction[]) {
  document.addEventListener('click', event => {
    if (!(event.target instanceof Element)) return;
    for (const action of actions) {
      const control = event.target.closest<HTMLButtonElement>(action.selector);
      if (!control) continue;
      if (action.selector === '[data-friend-id]' && !control.dataset.friendId) continue;
      try {
        void action.run(control);
      } catch (err) {
        console.error('click action failed:', action.selector, err);
      }
      break;
    }
  });
}
