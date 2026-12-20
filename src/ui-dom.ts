import { pokedexProgress } from './shared/economy.js';

export function $<Node extends HTMLElement = HTMLElement>(selector: string): Node {
  return document.querySelector<Node>(selector)!;
}

/** 图鉴头衔（身份条 / 车库页共用）：按已解锁车型数取当前阶段名，无解锁时给「新玩家」。 */
export function pokedexTitleOf(
  me: { unlockedModels?: readonly string[]; pokedexClaimed?: readonly number[] },
  models: readonly { id: string }[],
  cars: readonly { modelId: string; expiresAt: number }[]
): string {
  const unlocked = new Set<string>(me.unlockedModels || []);
  for (const c of cars) if (!c.expiresAt) unlocked.add(c.modelId);
  const pdx = pokedexProgress(unlocked.size, models.length || 26, me.pokedexClaimed || []);
  return pdx.current?.title || '新玩家';
}

export function $$<Node extends HTMLElement = HTMLElement>(selector: string): Node[] {
  return Array.from(document.querySelectorAll<Node>(selector));
}

// 移动端（≤700px）：场景即主页，其他页面以游戏弹窗面板展示（QQ 农场式）。
// 与 style.css 的视口断点保持一致：PC（>700px）沿用 main 分支的经典布局与样式。
export const isMobileUi = () => matchMedia('(max-width: 700px)').matches;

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

/** 格式化体验车剩余时间（如 "2天3时" / "7h30m" / "15m" / "即将到期"）。 */
export function formatTempRemaining(expiresAt: number, now = Date.now()): string {
  if (!expiresAt || expiresAt <= 0) return '';
  const leftMs = expiresAt - now;
  if (leftMs <= 0) return '即将到期';
  const totalMin = Math.max(1, Math.ceil(leftMs / 60000));
  const leftH = Math.floor(totalMin / 60);
  const leftM = totalMin % 60;
  if (leftH >= 24) {
    const days = Math.floor(leftH / 24);
    const remH = leftH % 24;
    return days + '天' + (remH ? remH + '时' : '');
  }
  if (leftH > 0) return leftH + 'h' + (leftM ? leftM + 'm' : '');
  return totalMin + 'm';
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
