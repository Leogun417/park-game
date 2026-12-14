import { $, $$, errorMessage, setTabBadge } from './ui-dom.js';
import { renderGarageView, renderSellConfirmation, styleDetailHtml } from './garage.js';
import { renderItemShop } from './item-shop.js';
import { renderMarketCars } from './car-market.js';
import { pokedexProgress } from './shared/economy.js';
import type { UiServices } from './ui-services.js';

export function createFleetUi({
  api, closeModal, isCarFull, loadAll, modelStyleBadge, openModal, state, toast
}: Pick<UiServices,
  'api' | 'closeModal' | 'isCarFull' | 'loadAll' | 'modelStyleBadge' | 'openModal' | 'state' | 'toast'
>) {
  function renderGarage() {
    if (!state.me) return;
    const unlocked = new Set(state.me.unlockedModels || []);
    for (const c of state.cars) if (!c.expiresAt) unlocked.add(c.modelId);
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
    { selector: '[data-buy-item]', run: async (buyItemBtn: HTMLButtonElement) => {
        buyItemBtn.disabled = true;
        try {
          const d = await api('/api/shop/buy', { method: 'POST', body: { itemId: buyItemBtn.dataset.buyItem! } });
          toast('已购买「' + d.itemName + '」（花费 ' + d.price.toLocaleString('zh-CN') + ' 金币）');
          await loadAll();
        } catch (err) {
          buyItemBtn.disabled = false;
          toast(errorMessage(err), true);
        }

    } },
    { selector: '[data-sell-car]', run: (sellCar: HTMLButtonElement) => {
        openSellModal(sellCar.dataset.sellCar!);

    } },
    { selector: '[data-buy]', run: async (buy: HTMLButtonElement) => {
        try {
          await api('/api/cars/buy', { method: 'POST', body: { modelId: buy.dataset.buy! } });
          toast('买车成功，已入库');
          loadAll();
        } catch (err) { toast(errorMessage(err), true); }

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
    { selector: '#btn-expand-fleet', run: async (expandFleetBtn: HTMLButtonElement) => {
        expandFleetBtn.disabled = true;
        try {
          const d = await api('/api/me/expand-fleet', { method: 'POST', body: {} });
          toast('已解锁第 ' + d.maxActiveCars + ' 辆同时出车名额，现在可同时派出 ' + d.maxActiveCars + ' 辆车！');
          await loadAll();
        } catch (err) {
          expandFleetBtn.disabled = false;
          toast(errorMessage(err), true);
        }

    } },
  ];

  return { bindControls, clicks, renderGarage, renderMarket };
}
