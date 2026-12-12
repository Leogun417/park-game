import { $, $$ } from './ui-dom.js';
import { escapeMarkup as esc, type ParkingScene } from './parking-scene.js';
import type { GameCar } from './game-api.js';
import type { createGameSync } from './game-sync.js';
import type { CarModel } from './garage.js';
import type { UiState } from './ui-state.js';
import { CAP_MINUTES, MINUTE_MS } from './shared/economy.js';
import { styleCopy } from './garage.js';

export function fmt(ts: number) {
  if (!ts) return '-';
  return new Date(ts).toLocaleString('zh-CN', { hour12: false });
}

export function toast(msg: string, warn?: boolean, duration = 3600) {
  const box = $('#toast-area');
  const el = document.createElement('div');
  el.className = 'toast' + (warn ? ' warn' : '');
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), duration);
}

export function isCarFull(car: Pick<GameCar, 'factor' | 'settledMinutes' | 'parkedAt'> | null) {
  return Boolean(car && car.factor > 0 && ((car.settledMinutes ?? 0) >= CAP_MINUTES ||
    (car.parkedAt && Date.now() - car.parkedAt >= CAP_MINUTES * MINUTE_MS)));
}

export function modelStyleBadge(m: CarModel) {
  const code = m.style || 'B';
  const label = m.styleInfo?.badge || styleCopy(code).badge;
  return '<button type="button" class="badge style-' + esc(code) + '" data-style-info="' + esc(code) +
    '" title="点开看这个性格的详细数值">T' + (m.tier || 1) + ' · ' + esc(label) + ' ⓘ</button>';
}

export function fmtDuration(ms: number) {
  const totalMin = Math.max(0, Math.ceil(ms / 60000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h ? (h + ' 小时 ' + (m ? m + ' 分钟' : '')) : (m + ' 分钟');
}

export function createUiShell(
  state: UiState,
  parkingScene: ParkingScene,
  closeDetails: () => void,
  onTabChange?: (tab: string) => void
) {
  function syncMuteUi() {
    parkingScene.setMuted(state.muted);
    localStorage.setItem('q_muted', state.muted ? '1' : '0');
    const btn = $('#btn-mute');
    if (btn) {
      btn.textContent = state.muted ? '🔇' : '🔊';
      btn.setAttribute('aria-pressed', String(state.muted));
      btn.title = state.muted ? '音效已静音，点击开启' : '音效已开启，点击静音';
    }
    const settingsBtn = $('#btn-toggle-mute');
    if (settingsBtn) settingsBtn.textContent = state.muted ? '开启音效' : '关闭音效';
    const settingsState = $('#settings-mute-state');
    if (settingsState) {
      settingsState.textContent = state.muted
        ? '当前：已静音（点击开启进出场提示音）'
        : '当前：已开启（停车与离场播放提示音）';
    }
  }

  function updateHeader() {
    if (!state.me) return;
    $('#me-nick').textContent = state.me.username || state.me.nickname;
    $('#me-coins').textContent = state.me.coins.toLocaleString('zh-CN');
  }

  function switchTab(name: string) {
    state.currentTab = name;
    $$('.tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
    $$('.tab-panel').forEach(p => p.classList.toggle('active', p.id === 'tab-' + name));
    onTabChange?.(name);
  }

  function openModal(title: string, content: string) {
    state.modalCloseHook = null;
    const modal = $<HTMLDialogElement>('#modal-box');
    $('#modal-content').innerHTML = '<header class="parking-dialog-header"><h2 id="modal-title">' + esc(title) +
      '</h2><button type="button" class="dialog-close" aria-label="关闭" id="modal-cancel">×</button></header>' +
      content;
    $('#modal-cancel').onclick = closeModal;
    modal.showModal();
  }

  function closeModal() {
    closeDetails();
    const hook = state.modalCloseHook;
    state.modalCloseHook = null;
    $<HTMLDialogElement>('#modal-box').close();
    $('#modal-content').replaceChildren();
    if (hook) hook();
  }

  function toggleMute() {
    state.muted = !state.muted;
    syncMuteUi();
    toast(state.muted ? '已开启静音模式' : '已开启音效');
  }

  function bindControls(sync: ReturnType<typeof createGameSync>, handleForegroundResume: () => void) {
    $('#btn-mute').onclick = toggleMute;
    $$('.tabs button[data-tab]').forEach(button => button.onclick = () => {
      const tab = button.dataset.tab;
      if (!tab) return;
      switchTab(tab);
      if (Date.now() - sync.lastLoadAt > 5000) sync.scheduleRefresh();
    });

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) handleForegroundResume();
    });
    window.addEventListener('focus', handleForegroundResume);
    window.addEventListener('pageshow', event => { if (event.persisted) handleForegroundResume(); });
    window.addEventListener('online', handleForegroundResume);

    const modal = $<HTMLDialogElement>('#modal-box');
    modal.addEventListener('cancel', event => {
      event.preventDefault();
      closeModal();
    });
    modal.onclick = event => {
      if (event.target === modal) closeModal();
    };
  }

  return { syncMuteUi, toggleMute, updateHeader, switchTab, openModal, closeModal, bindControls };
}
