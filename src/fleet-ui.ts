import { $, $$, errorMessage, setTabBadge } from './ui-dom.js';
import { escapeMarkup as esc, showcaseVehicleImage as carImg } from './parking-scene.js';
import { renderDispatchDetailModal, renderDispatchGuideModal, renderDispatchModal, renderGarageView, renderPokedexModal, renderSellConfirmation, styleDetailHtml } from './garage.js';
import { renderMyItems, renderItemShop } from './item-shop.js';
import { renderMarketCars, pickActiveBuyDiscount } from './car-market.js';
import { pokedexProgress } from './shared/economy.js';
import { playFireworksAndRedPackets, showCarReveal, showCardReveal } from './vfx.js';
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
    const pdx = pokedexProgress(unlocked.size, state.models.length || 36, state.me.pokedexClaimed || []);
    const eventBadge = (state.activeEvent?.loginGiftClaimable ? 1 : 0) + (state.activeEvent?.marketPromo?.dailyClaimable ? 1 : 0);
    setTabBadge('garage', pdx.claimableCount + (state.dispatchState?.claimableCount || 0) + eventBadge);
    $('#tab-garage').innerHTML = renderGarageView({
      me: state.me, cars: state.cars, dispatch: state.dispatchState, activeEvent: state.activeEvent, modelCount: state.models.length, sellRefundRate: state.sellRefundRate, slot3Price: state.slot3Price, garageSubTab: state.garageSubTab, isCarFull, modelStyleBadge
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
      models: state.models, specialModels: state.specialModels, cars: state.cars, unlockedModelIds: [...unlockedModelSet()], coins: state.me.coins, filter: state.marketFilter, maxPerModel: state.maxPerModel, sellRefundRate: state.sellRefundRate, activeEvent: state.activeEvent, selectedBuyDiscountKey: state.marketBuyDiscountKey, modelStyleBadge
    });
    $('#market-count').textContent = '共 ' + count + ' 款';
    $('#market-cars').innerHTML = cards;
  }

  function openSellModal(carId: string) {
    const car = state.cars.find(c => c.id === carId && c.status === 'IDLE');
    if (!car) return toast('只能卖出空闲车辆', true);
    if (car.expiresAt) return toast('活动体验车不可二手卖出', true);
    if (state.cars.filter(c => !c.expiresAt).length <= 1) return toast('至少保留 1 辆永久车辆，无法卖出', true);
    openModal('确认二手卖出', renderSellConfirmation(car, state.sellRefundRate, state.activeEvent));
    const sel = document.getElementById('sell-discount-select') as HTMLSelectElement | null;
    const preview = document.getElementById('sell-refund-preview');
    const baseRefund = Math.floor(car.model.price * state.sellRefundRate);
    if (sel && preview) {
      sel.onchange = () => {
        const val = sel.value;
        let rate = state.sellRefundRate;
        const promo = state.activeEvent?.marketPromo;
        if (val === 'promo' && promo) rate = promo.sellRate;
        else if (val.startsWith('voucher:') && promo) {
          const found = promo.vouchers.find(v => v.id === val.slice(8));
          if (found) rate = found.rate;
        }
        const refund = Math.floor(car.model.price * rate);
        const bonus = Math.max(0, refund - baseRefund);
        preview.innerHTML = Math.round(rate * 100) + '% 回收可得：<b>+' + refund.toLocaleString('zh-CN') + ' 金币</b>' +
          (bonus > 0 ? ' <span class="badge hot">多赚 +' + bonus.toLocaleString('zh-CN') + '</span>' : '');
      };
    }
    $('#sell-confirm').onclick = async (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      btn.disabled = true;
      try {
        const val = sel?.value || 'none';
        const discount = val === 'promo'
          ? { type: 'promo' }
          : val.startsWith('voucher:')
            ? { type: 'voucher', voucherId: val.slice(8) }
            : undefined;
        const d = await api('/api/cars/sell', { method: 'POST', body: discount ? { carId: car.id, discount } : { carId: car.id } });
        closeModal();
        toast('已卖出 ' + d.modelName + '，回收 +' + d.refund.toLocaleString('zh-CN') + ' 金币' + (d.bonusCoins ? '（多赚 +' + d.bonusCoins.toLocaleString('zh-CN') + '）' : ''));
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
    // 车库子页签（车辆/副业/图鉴）：重渲后由面板观察者同步进打开中的弹层；
    // 回顶要等观察者重克隆完成（微任务）后再执行，否则会被恢复旧滚动位置覆盖
    { selector: '[data-garage-sub]', run: (subBtn: HTMLButtonElement) => {
        state.garageSubTab = subBtn.dataset.garageSub || 'cars';
        renderGarage();
        setTimeout(() => {
          const sheetBody = document.getElementById('sheet-body');
          if (sheetBody) sheetBody.scrollTop = 0;
        }, 0);
    } },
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
    { selector: '[data-claim-event-gift]', run: async (btn: HTMLButtonElement) => {
        btn.disabled = true;
        try {
          const d = await api('/api/event/claim-gift', { method: 'POST', body: {} });
          const extras: string[] = [];
          if (d.tempCarName) extras.push('获赠 ' + d.tempCarHours + 'h「' + d.tempCarName + '」');
          if (d.voucher) extras.push('获赠 ' + d.voucher.icon + '「' + d.voucher.tierName + ' · ' + d.voucher.label + '」');
          toast('🎁 领取成功！+' + d.giftCoins.toLocaleString('zh-CN') + ' 金币' + (extras.length ? '，' + extras.join('，') : '') + '！');
          if (d.voucher) {
            showCardReveal({
              tier: d.voucher.tier,
              icon: d.voucher.icon,
              title: d.voucher.label,
              subtitle: d.voucher.tierName + ' · 另赠 +' + d.giftCoins.toLocaleString('zh-CN') + ' 金币',
              badge: '🧧 跨年好运礼'
            });
          } else if (d.tempCarName) {
            showCardReveal({
              tier: 'special',
              icon: '🛷',
              title: d.tempCarName,
              subtitle: d.tempCarHours + 'h 限定体验车 · +' + d.giftCoins.toLocaleString('zh-CN') + ' 金币',
              badge: '🎁 节日大礼包'
            });
          }
          await loadAll();
        } catch (err) {
          btn.disabled = false;
          toast(errorMessage(err), true);
        }
    } },
    { selector: '[data-claim-daily-voucher]', run: async (btn: HTMLButtonElement) => {
        btn.disabled = true;
        try {
          const d = await api('/api/event/claim-daily', { method: 'POST', body: {} });
          toast('🎟️ 抽中 ' + d.voucher.icon + '「' + d.voucher.tierName + ' · ' + d.voucher.label + '」！');
          showCardReveal({
            tier: d.voucher.tier,
            icon: d.voucher.icon,
            title: d.voucher.label,
            subtitle: d.voucher.tierName,
            badge: '📅 每日焕新活跃签'
          });
          await loadAll();
        } catch (err) {
          btn.disabled = false;
          toast(errorMessage(err), true);
        }
    } },
    { selector: '[data-merge-vouchers]', run: async (btn: HTMLButtonElement) => {
        const tier = btn.dataset.mergeVouchers as 'silver' | 'gold';
        btn.disabled = true;
        try {
          const d = await api('/api/event/vouchers/merge', { method: 'POST', body: { tier } });
          toast('✨ 3 合 1 升级成功！获得 ' + d.voucher.icon + '「' + d.voucher.tierName + ' · ' + d.voucher.label + '」！');
          showCardReveal({
            tier: d.voucher.tier,
            icon: d.voucher.icon,
            title: d.voucher.label,
            subtitle: d.voucher.tierName,
            badge: '✨ 3 合 1 升级成功'
          });
          await loadAll();
        } catch (err) {
          btn.disabled = false;
          toast(errorMessage(err), true);
        }
    } },
    { selector: '[data-cashout-voucher]', run: (btn: HTMLButtonElement) => {
        const voucherId = btn.dataset.cashoutVoucher!;
        const v = state.activeEvent?.marketPromo?.vouchers.find(x => x.id === voucherId);
        if (!v) return toast('该焕新券不存在', true);
        openModal('确认折现焕新券',
          '<p>将 ' + esc(v.icon) + ' <b>' + esc(v.tierName) + '（' + esc(v.label) + '）</b>折现为 <b>+' + v.cashoutCoins.toLocaleString('zh-CN') + '</b> 金币新年红包？</p>' +
          '<p class="vehicle-status-note">折现后该券即刻消耗，操作不可撤销。</p>' +
          '<footer class="parking-dialog-footer"><button type="button" class="btn" id="cashout-no">再留着</button>' +
          '<button type="button" class="dialog-action" id="cashout-yes">确认折现</button></footer>');
        $('#cashout-no').onclick = closeModal;
        const yes = $<HTMLButtonElement>('#cashout-yes');
        yes.onclick = async () => {
          yes.disabled = true;
          try {
            const d = await api('/api/event/vouchers/cashout', { method: 'POST', body: { voucherId } });
            closeModal();
            toast('🧧 焕新券折现成功，+' + d.cashoutCoins.toLocaleString('zh-CN') + ' 金币已入账！');
            await loadAll();
          } catch (err) {
            yes.disabled = false;
            toast(errorMessage(err), true);
          }
        };
    } },
    { selector: '[data-market-discount]', run: (btn: HTMLButtonElement) => {
        state.marketBuyDiscountKey = btn.dataset.marketDiscount || 'auto';
        renderMarket();
    } },
    { selector: '[data-abandon-temp]', run: (btn: HTMLButtonElement) => {
        const carId = btn.dataset.abandonTemp!;
        const car = state.cars.find(c => c.id === carId && c.expiresAt > 0 && c.status === 'IDLE');
        if (!car) return toast('只能放弃空闲中的体验车', true);
        openModal('确认折现放弃体验车',
          '<p>放弃 <b>' + esc(car.model.name) + '</b> 后，该体验车将立即回收并按等效基础收益的 20% 折现为金币，方便继续通过派遣获取其他体验车。</p>' +
          '<footer class="parking-dialog-footer"><button type="button" class="btn" id="abandon-no">先留着</button>' +
          '<button type="button" class="dialog-action" id="abandon-yes">确认折现放弃</button></footer>');
        $('#abandon-no').onclick = closeModal;
        const yes = $<HTMLButtonElement>('#abandon-yes');
        yes.onclick = async () => {
          yes.disabled = true;
          try {
            const d = await api('/api/cars/abandon-temp', { method: 'POST', body: { carId } });
            closeModal();
            toast('已折现放弃 ' + d.modelName + '，获得 +' + d.refund.toLocaleString('zh-CN') + ' 金币');
            await loadAll();
          } catch (err) {
            yes.disabled = false;
            toast(errorMessage(err), true);
          }
        };
    } },
    { selector: '[data-dispatch-guide]', run: () => {
        openModal('📋 闲车副业派遣说明', renderDispatchGuideModal(state.dispatchState, state.cars));
    } },
    { selector: '[data-dispatch-details]', run: (btn: HTMLButtonElement) => {
        const car = state.cars.find(c => c.id === btn.dataset.dispatchDetails && c.status === 'DISPATCHED');
        if (!car) return toast('该车辆当前未在派遣中', true);
        openModal('💼 派遣车辆详情', renderDispatchDetailModal(car, state.dispatchState, modelStyleBadge));
    } },
    { selector: '[data-dispatch-car]', run: (btn: HTMLButtonElement) => {
        const car = state.cars.find(c => c.id === btn.dataset.dispatchCar && c.status === 'IDLE');
        if (!car) return toast('只能派遣空闲车辆', true);
        if (car.expiresAt) return toast('限时体验车不可外出派遣', true);
        const luckQty = state.shopState.items.find(it => it.id === 'dispatch_luck')?.qty || 0;
        openModal('💼 选择副业派遣项目', renderDispatchModal(car, state.dispatchState, luckQty));
    } },
    { selector: '[data-dispatch-start]', run: async (btn: HTMLButtonElement) => {
        btn.disabled = true;
        try {
          const minTier = Number(btn.dataset.dispatchMinTier || 1);
          const missionId = btn.dataset.dispatchStart!;
          const luckCheck = document.getElementById('dispatch-use-luck') as HTMLInputElement | null;
          const useLuck = Boolean(luckCheck?.checked && (minTier >= 2 || missionId === 'newyear_parade'));
          const d = await api('/api/dispatch/start', {
            method: 'POST',
            body: { carId: btn.dataset.dispatchCarId!, missionId, useLuck }
          });
          closeModal();
          toast('已派出 ' + d.dispatch.modelName + ' 执行「' + d.dispatch.missionName + '」' + (useLuck ? '（🍀 已附副业幸运符 +5%）' : ''));
          await loadAll();
        } catch (err) {
          btn.disabled = false;
          toast(errorMessage(err), true);
        }
    } },
    { selector: '[data-dispatch-claim]', run: async (btn: HTMLButtonElement) => {
        btn.disabled = true;
        try {
          const d = await api('/api/dispatch/claim', {
            method: 'POST',
            body: { dispatchId: btn.dataset.dispatchClaim! }
          });
          closeModal();
          toast('🎉 ' + d.modelName + ' 收工！' + d.summary);
          if (d.bonusType === 'temp_car' && d.bonusName) {
            showCardReveal({
              tier: 'special',
              icon: '✨',
              title: d.bonusName,
              subtitle: d.summary,
              badge: '🚗 派遣喜提限定车'
            });
          } else if (d.bonusType === 'voucher' && d.bonusName) {
            const vTier = d.bonusName.includes('彩券') ? 'prism' : d.bonusName.includes('金券') ? 'gold' : 'silver';
            showCardReveal({
              tier: vTier,
              icon: vTier === 'prism' ? '🟨' : vTier === 'gold' ? '🟪' : '🟦',
              title: d.bonusName,
              subtitle: d.summary,
              badge: '🎊 贺岁巡游掉落'
            });
          }
          await loadAll();
        } catch (err) {
          btn.disabled = false;
          toast(errorMessage(err), true);
        }
    } },
    { selector: '[data-dispatch-cancel]', run: (btn: HTMLButtonElement) => {
        const dispatchId = btn.dataset.dispatchCancel!;
        openModal('确认提前召回',
          '<p>提前召回后车辆将立刻恢复空闲，但<b>不会获得任何酬劳</b>，且<b>今日派遣次数不退还</b>。</p>' +
          '<footer class="parking-dialog-footer"><button type="button" class="btn" id="dsp-cancel-no">继续干活</button>' +
          '<button type="button" class="dialog-action danger" id="dsp-cancel-yes">确认召回</button></footer>');
        $('#dsp-cancel-no').onclick = closeModal;
        const yes = $<HTMLButtonElement>('#dsp-cancel-yes');
        yes.onclick = async () => {
          yes.disabled = true;
          try {
            await api('/api/dispatch/cancel', { method: 'POST', body: { dispatchId } });
            closeModal();
            toast('已提前召回车辆');
            await loadAll();
          } catch (err) {
            yes.disabled = false;
            toast(errorMessage(err), true);
          }
        };
    } },
    { selector: '[data-buy]', run: (buy: HTMLButtonElement) => {
        const model = state.models.find(m => m.id === buy.dataset.buy);
        if (!model) return toast('车型不存在', true);
        if (!state.me) return;
        const activeDiscount = pickActiveBuyDiscount(state.activeEvent, state.marketBuyDiscountKey);
        const effPrice = activeDiscount ? Math.floor(model.price * activeDiscount.rate) : model.price;
        const saved = Math.max(0, model.price - effPrice);
        if (state.me.coins < effPrice) return toast('金币不足', true);
        const owned = state.cars.filter(c => c.modelId === model.id).length;
        const refund = Math.floor(model.price * state.sellRefundRate);
        openModal('确认购买车辆',
          '<section class="vehicle-hero">' + carImg(model, 'vehicle-hero-art', true) +
          '<div><h3>' + esc(model.name) + '</h3>' +
          (saved > 0
            ? '<p>原价：<span class="price-orig">' + model.price.toLocaleString('zh-CN') + '</span> · 折后实付：<b class="price-disc">' + effPrice.toLocaleString('zh-CN') + '</b> 金币（立省 ' + saved.toLocaleString('zh-CN') + '）</p>' +
              '<p class="sub">使用优惠：' + esc(activeDiscount!.label) + '</p>'
            : '<p>售价：<b>' + model.price.toLocaleString('zh-CN') + '</b> 金币（已拥有 ' + owned + '/' + state.maxPerModel + '）</p>') +
          '<p>购买后余额：' + (state.me.coins - effPrice).toLocaleString('zh-CN') + ' 金币</p></div></section>' +
          '<p class="vehicle-status-note">车辆直接入库；日后二手卖出按 ' + Math.round(state.sellRefundRate * 100) +
          '% 回收（约 ' + refund.toLocaleString('zh-CN') + ' 金币），操作不可撤销。</p>' +
          '<footer class="parking-dialog-footer"><button type="button" class="btn" id="buy-car-cancel">再想想</button>' +
          '<button type="button" class="dialog-action" id="buy-car-confirm">确认购买</button></footer>');
        $('#buy-car-cancel').onclick = closeModal;
        const btn = $<HTMLButtonElement>('#buy-car-confirm');
        btn.onclick = async () => {
          btn.disabled = true;
          try {
            const discount = activeDiscount
              ? (activeDiscount.type === 'promo' ? { type: 'promo' } : { type: 'voucher', voucherId: activeDiscount.voucherId })
              : undefined;
            const d = await api('/api/cars/buy', { method: 'POST', body: discount ? { modelId: model.id, discount } : { modelId: model.id } });
            closeModal();
            toast('买车成功，已入库' + (d.savedCoins ? '（🧧 立省 ' + d.savedCoins.toLocaleString('zh-CN') + ' 金币）' : ''));
            showCarReveal({
              name: model.name,
              image: model.showcaseImage || model.image,
              fallbackImage: model.image,
              tier: model.tier,
              priceText: d.savedCoins
                ? '实付 ' + (d.paidPrice ?? effPrice).toLocaleString('zh-CN') + ' 金币 · 立省 ' + d.savedCoins.toLocaleString('zh-CN')
                : '售价 ' + model.price.toLocaleString('zh-CN') + ' 金币 · 已驶入车库'
            });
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
        const pdx = pokedexProgress(unlocked.size, state.models.length || 36, state.me.pokedexClaimed || []);
        openModal('车型图鉴', renderPokedexModal(state.models, unlocked, pdx.bonusPct), { wide: true });
    } },
    { selector: '#btn-my-items', run: () => {
        openModal('我的道具', renderMyItems({ ...state.shopState, reportCoffeeActive: state.reportCoffeeActive || state.shopState.reportCoffeeActive }));
    } },
    { selector: '[data-use-coffee]', run: async (btn: HTMLButtonElement) => {
        btn.disabled = true;
        try {
          await api('/api/items/use', { method: 'POST', body: { itemId: 'report_coffee' } });
          state.reportCoffeeActive = true;
          state.reportCooldownUntil = 0;
          closeModal();
          toast('☕ 提神冰美式生效！免费举报冷却已清零，下次免费早举报成功率 +10%（上限 85%）');
          await loadAll();
        } catch (err) {
          btn.disabled = false;
          toast(errorMessage(err), true);
        }
    } },
    { selector: '[data-open-party-gift]', run: () => {
        const me = state.me;
        if (!me) return;
        const lotMap = new Map<string, { id: string; label: string }>();
        for (const s of state.slots) {
          if (s.isPublic || lotMap.has(s.ownerId)) continue;
          const name = s.ownerDisplayParkName || (s.ownerNickname + '的停车场');
          lotMap.set(s.ownerId, { id: s.ownerId, label: name + (s.ownerId === me.id ? '（我家）' : '') });
        }
        const lots = [...lotMap.values()];
        if (!lots.length) return toast('暂无可燃放烟花的活跃车场', true);
        const defaultId = lotMap.has(state.activeLotOwnerId) ? state.activeLotOwnerId : lots[0].id;
        openModal('🧧 燃放满院发糖烟花',
          '<form id="party-gift-form">' +
          '<label class="dialog-field">选择车场（须至少有 1 辆停满 15m 外来车）<select id="party-gift-lot">' +
          lots.map(l => '<option value="' + esc(l.id) + '"' + (l.id === defaultId ? ' selected' : '') + '>' + esc(l.label) + '</option>').join('') +
          '</select></label>' +
          '<label class="dialog-field" style="margin-top:10px">烟花祝福语（最多 20 字，同步上朋友圈）' +
          '<input id="party-gift-msg" maxlength="20" value="大家停车发大财，沾沾喜气！" placeholder="大家停车发大财，沾沾喜气！"></label>' +
          '<p class="vehicle-status-note">给车位主及院内停满 15m 的外来车主（不含自己）每人派发 3% 双方最小车队基准彩头（保底 500，每人每日限领 2 次）。</p>' +
          '<footer class="parking-dialog-footer"><button type="button" class="btn" id="party-gift-cancel">再想想</button>' +
          '<button class="dialog-action" id="party-gift-confirm">🧧 点燃烟花</button></footer></form>');
        $('#party-gift-cancel').onclick = closeModal;
        $('#party-gift-form').onsubmit = async (e) => {
          e.preventDefault();
          const confirmBtn = $<HTMLButtonElement>('#party-gift-confirm');
          confirmBtn.disabled = true;
          try {
            const targetId = $<HTMLSelectElement>('#party-gift-lot').value;
            const message = $<HTMLInputElement>('#party-gift-msg').value;
            const d = await api('/api/items/use', { method: 'POST', body: { itemId: 'party_gift', targetId, extra: { message } } });
            closeModal();
            playFireworksAndRedPackets(message || '大家停车发大财，沾沾喜气！');
            toast('🧧 烟花绽放！向 ' + (d.rewardedCount ?? 0) + ' 位好友共派发 +' + (d.totalPaid ?? 0).toLocaleString('zh-CN') + ' 金币彩头！');
            await loadAll();
          } catch (err) {
            confirmBtn.disabled = false;
            toast(errorMessage(err), true);
          }
        };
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
