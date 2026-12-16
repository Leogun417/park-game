import { $, $$, errorMessage, setTabBadge } from './ui-dom.js';
import { escapeMarkup as esc, showcaseVehicleImage as carImg } from './parking-scene.js';
import { renderGarageView, renderPokedexModal, renderSellConfirmation, styleDetailHtml } from './garage.js';
import { renderMyItems, renderItemShop } from './item-shop.js';
import { renderMarketCars } from './car-market.js';
import { pokedexProgress } from './shared/economy.js';
import type { UiServices } from './ui-services.js';

export function createFleetUi({
  api, closeModal, isCarFull, loadAll, modelStyleBadge, openModal, state, toast
}: Pick<UiServices,
  'api' | 'closeModal' | 'isCarFull' | 'loadAll' | 'modelStyleBadge' | 'openModal' | 'state' | 'toast'
>) {
  // 已点亮车型 = 历史解锁记录 + 当前持有的永久车（体验车不点亮）
  function unlockedModelSet(): Set<string> {
    const unlocked = new Set(state.me?.unlockedModels || []);
    for (const c of state.cars) if (!c.expiresAt) unlocked.add(c.modelId);
    return unlocked;
  }

  function renderGarage() {
    if (!state.me) return;
    const unlocked = unlockedModelSet();
    const pdx = pokedexProgress(unlocked.size, state.models.length || 26, state.me.pokedexClaimed || []);
    setTabBadge('garage', pdx.claimableCount);
    $('#tab-garage').innerHTML = renderGarageView({
      me: state.me, cars: state.cars, modelCount: state.models.length, sellRefundRate: state.sellRefundRate, slot3Price: state.slot3Price, isCarFull, modelStyleBadge
    });
  }

  function renderMarket() {
    if (!state.me) return;
    $$('[data-market-sub]').forEach(btn => {
      const active = btn.dataset.marketSub === state.marketSubTab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    // 购车筛选工具行只在「购车中心」页签显示
    const shopToolbar = document.querySelector('.shop-toolbar');
    if (shopToolbar) shopToolbar.classList.toggle('hidden', state.marketSubTab !== 'cars');
    $('#market-cars-pane').classList.toggle('hidden', state.marketSubTab !== 'cars');
    $('#market-items-pane').classList.toggle('hidden', state.marketSubTab !== 'items');

    if (state.marketSubTab === 'items') {
      const { summary, cards } = renderItemShop(state.shopState, state.me.coins);
      $('#shop-items-sub').textContent = summary;
      $('#shop-items-grid').innerHTML = cards;
      return;
    }

    $$('[data-market-filter]').forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.marketFilter === state.marketFilter));
    });
    const { count, cards } = renderMarketCars({
      models: state.models, cars: state.cars, coins: state.me.coins, filter: state.marketFilter, maxPerModel: state.maxPerModel, sellRefundRate: state.sellRefundRate, modelStyleBadge
    });
    $('#market-count').textContent = '共 ' + count + ' 款';
    $('#market-cars').innerHTML = cards;
  }

  function openSellModal(carId: string) {
    const car = state.cars.find(c => c.id === carId && c.status === 'IDLE');
    if (!car) return toast('只能卖出空闲车辆', true);
    if (car.expiresAt) return toast('活动体验车不可二手卖出', true);
    if (state.cars.filter(c => !c.expiresAt).length <= 1) return toast('至少保留 1 辆永久车辆，无法卖出', true);
    openModal('确认二手卖出', renderSellConfirmation(car, state.sellRefundRate));
    $('#sell-confirm').onclick = async (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      btn.disabled = true;
      try {
        const d = await api('/api/cars/sell', { method: 'POST', body: { carId: car.id } });
        closeModal();
        toast('已卖出 ' + d.modelName + '，回收 +' + d.refund.toLocaleString('zh-CN') + ' 金币');
        await loadAll();
      } catch (err) {
        btn.disabled = false;
        toast(errorMessage(err), true);
      }
    };
  }

  function bindControls() {
    // 筛选按钮走 clicks 委托（弹窗面板里的是克隆节点，直接 onclick 绑不到）
  }

  const clicks = [
    { selector: '[data-market-filter]', run: (button: HTMLButtonElement) => {
        const filter = button.dataset.marketFilter;
        if (filter === 'all' || filter === 'available' || filter === 'unavailable') state.marketFilter = filter;
        renderMarket();

    } },
    { selector: '[data-market-sub]', run: (marketSubBtn: HTMLButtonElement) => {
        state.marketSubTab = marketSubBtn.dataset.marketSub!;
        renderMarket();
        const sheetBody = document.getElementById('sheet-body');
        if (sheetBody) sheetBody.scrollTop = 0;
    } },
    { selector: '[data-claim-return]', run: async (button: HTMLButtonElement) => {
        button.disabled = true;
        try {
          const result = await api('/api/shop/claim', { method: 'POST', body: { returnId: button.dataset.claimReturn! } });
          toast('已领取「' + result.itemName + '」');
          await loadAll();
        } catch (err) {
          button.disabled = false;
          toast(errorMessage(err), true);
        }
    } },
    { selector: '[data-buy-item]', run: (buyItemBtn: HTMLButtonElement) => {
        const item = (state.shopState.items || []).find(it => it.id === buyItemBtn.dataset.buyItem);
        if (!item) return toast('道具不存在', true);
        if (!state.me) return;
        const price = item.price;
        if (item.qty >= item.bagCap) return toast('背包已满，请先使用或等待回库补偿', true);
        if (state.me.coins < price) return toast('金币不足', true);
        const periodText = item.period === 'week' ? '本周' : '今日';
        openModal('确认购买道具',
          '<h3>' + esc(item.icon) + ' ' + esc(item.name) + '</h3>' +
          '<p>实付：<b>' + price.toLocaleString('zh-CN') + '</b> 金币（' + periodText + '剩余 ' + item.remainingLimit + '/' + item.limit + '）</p>' +
          '<p>购买后背包 ' + (item.qty + 1) + '/' + item.bagCap + ' · 余额 ' + (state.me.coins - price).toLocaleString('zh-CN') + ' 金币</p>' +
          (item.id === 'bounty' ? '<p class="vehicle-status-note">随手拍先买先用，使用时按该张购价实扣，购买操作不可撤销。</p>' : '') +
          '<footer class="parking-dialog-footer"><button type="button" class="btn" id="buy-item-cancel">再想想</button>' +
          '<button type="button" class="dialog-action" id="buy-item-confirm">确认购买</button></footer>');
        $('#buy-item-cancel').onclick = closeModal;
        const btn = $<HTMLButtonElement>('#buy-item-confirm');
        btn.onclick = async () => {
          btn.disabled = true;
          try {
            const d = await api('/api/shop/buy', { method: 'POST', body: { itemId: item.id } });
            closeModal();
            toast('已购买「' + d.itemName + '」（花费 ' + d.price.toLocaleString('zh-CN') + ' 金币）');
            await loadAll();
          } catch (err) {
            btn.disabled = false;
            toast(errorMessage(err), true);
          }
        };
    } },
    { selector: '[data-sell-car]', run: (sellCar: HTMLButtonElement) => {
        openSellModal(sellCar.dataset.sellCar!);

    } },
    { selector: '[data-buy]', run: (buy: HTMLButtonElement) => {
        const model = state.models.find(m => m.id === buy.dataset.buy);
        if (!model) return toast('车型不存在', true);
        if (!state.me) return;
        if (state.me.coins < model.price) return toast('金币不足', true);
        const owned = state.cars.filter(c => c.modelId === model.id).length;
        const refund = Math.floor(model.price * state.sellRefundRate);
        openModal('确认购买车辆',
          '<section class="vehicle-hero">' + carImg(model, 'vehicle-hero-art', true) +
          '<div><h3>' + esc(model.name) + '</h3>' +
          '<p>售价：<b>' + model.price.toLocaleString('zh-CN') + '</b> 金币（已拥有 ' + owned + '/' + state.maxPerModel + '）</p>' +
          '<p>购买后余额：' + (state.me.coins - model.price).toLocaleString('zh-CN') + ' 金币</p></div></section>' +
          '<p class="vehicle-status-note">车辆直接入库；日后二手卖出按 ' + Math.round(state.sellRefundRate * 100) +
          '% 回收（约 ' + refund.toLocaleString('zh-CN') + ' 金币），操作不可撤销。</p>' +
          '<footer class="parking-dialog-footer"><button type="button" class="btn" id="buy-car-cancel">再想想</button>' +
          '<button type="button" class="dialog-action" id="buy-car-confirm">确认购买</button></footer>');
        $('#buy-car-cancel').onclick = closeModal;
        const btn = $<HTMLButtonElement>('#buy-car-confirm');
        btn.onclick = async () => {
          btn.disabled = true;
          try {
            await api('/api/cars/buy', { method: 'POST', body: { modelId: model.id } });
            closeModal();
            toast('买车成功，已入库');
            await loadAll();
          } catch (err) {
            btn.disabled = false;
            toast(errorMessage(err), true);
          }
        };
    } },
    { selector: '[data-claim-pokedex]', run: async (claimBtn: HTMLButtonElement) => {
        claimBtn.disabled = true;
        const raw = claimBtn.dataset.claimPokedex;
        const body = raw && raw !== 'all' ? { count: Number(raw) } : {};
        try {
          const d = await api('/api/pokedex/claim', { method: 'POST', body });
          toast('🏅 图鉴阶段奖励已到账 +' + d.reward.toLocaleString('zh-CN') + ' 金币（当前「' + d.highestTitle + '」· 永久收益 +' + d.bonusPct + '%）');
          await loadAll();
        } catch (err) {
          claimBtn.disabled = false;
          toast(errorMessage(err), true);
        }

    } },
    { selector: '[data-style-info]', run: (badgeBtn: HTMLButtonElement) => {
        openModal('三类车型对比', styleDetailHtml(badgeBtn.dataset.styleInfo));
    } },
    { selector: '[data-pokedex-view]', run: () => {
        if (!state.me) return;
        const unlocked = unlockedModelSet();
        const pdx = pokedexProgress(unlocked.size, state.models.length || 26, state.me.pokedexClaimed || []);
        openModal('车型图鉴', renderPokedexModal(state.models, unlocked, pdx.bonusPct));
    } },
    { selector: '#btn-my-items', run: () => {
        openModal('我的道具', renderMyItems(state.shopState));
    } },
    { selector: '#btn-expand-fleet', run: () => {
        const me = state.me;
        if (!me) return;
        const maxActive = me.maxActiveCars || 2;
        const maxLimit = me.maxActiveCarsLimit || 4;
        const nextExp = me.nextExpansion ||
          (maxActive === 2 ? { next: 3, price: state.slot3Price } : maxActive === 3 ? { next: 4, price: 450000 } : null);
        if (!nextExp || maxActive >= maxLimit) return toast('已解锁最高出车上限', true);
        if (me.coins < nextExp.price) return toast('金币不足', true);
        openModal('确认扩编车队',
          '<p>花 <b>' + nextExp.price.toLocaleString('zh-CN') + '</b> 金币解锁第 <b>' + nextExp.next +
          '</b> 辆出车名额，同时出车上限 ' + maxActive + ' → <b>' + nextExp.next + '</b>（封顶 ' + maxLimit + ' 辆）。</p>' +
          '<p>购买后余额：' + (me.coins - nextExp.price).toLocaleString('zh-CN') + ' 金币</p>' +
          '<p class="vehicle-status-note">执照费全额计入总资产，名额永久有效，操作不可撤销。</p>' +
          '<footer class="parking-dialog-footer"><button type="button" class="btn" id="expand-fleet-cancel">再想想</button>' +
          '<button type="button" class="dialog-action" id="expand-fleet-confirm">确认扩编</button></footer>');
        $('#expand-fleet-cancel').onclick = closeModal;
        const btn = $<HTMLButtonElement>('#expand-fleet-confirm');
        btn.onclick = async () => {
          btn.disabled = true;
          try {
            const d = await api('/api/me/expand-fleet', { method: 'POST', body: {} });
            closeModal();
            toast('已解锁第 ' + d.maxActiveCars + ' 辆同时出车名额，现在可同时派出 ' + d.maxActiveCars + ' 辆车！');
            await loadAll();
          } catch (err) {
            btn.disabled = false;
            toast(errorMessage(err), true);
          }
        };
    } },
  ];

  return { bindControls, clicks, renderGarage, renderMarket };
}
