'use strict';

// 旧业务用例以最新车场为操作目标。显式传入的快照（包括缺失身份）原样发送。
module.exports = function parkingRequest(request) {
  return async (route, token, body, expected) => {
    if (route === 'unpark-all' && !('parkingIds' in body)) {
      const { cars } = await request('cars', token);
      body = { ...body, parkingIds: cars.filter(c => c.parkedSlotId).map(c => c.parkingId) };
    }
    const item = route === 'items/use' && ['insure', 'shield', 'bounty'].includes(body.itemId);
    if ((item || ['unpark', 'ticket', 'report'].includes(route)) && !('parkingId' in body)) {
      const { slots } = await request('slots', token);
      const slotId = body.itemId === 'bounty' ? body.targetId : body.slotId;
      const slot = slots.find(s => slotId ? s.id === slotId : s.car?.id === (body.carId || body.targetId));
      if (item && body.itemId === 'bounty') body = { bountyPrice: slot?.car?.ticketPenalty?.bounty?.paidPrice, ...body };
      if (route === 'report' || (item && body.itemId === 'bounty')) body = { reportStage: slot?.car?.ticketPenalty?.report.stage, ...body };
      body = { ...body, parkingId: slot?.car?.parkingId };
    }
    return request(route, token, body, expected);
  };
};
