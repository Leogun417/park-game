'use strict';

// from Python via stdin. Pass economics inputs to the compiled functions to validate both coefficient sets.
const fs = require('node:fs');
const { baseIncomeForPrice, MODELS } = require('../../runtime/server/catalog.js');
const { enforcementQuote, parkingIncomeAt, ticketHostReward, daylightMinutes } = require('../../runtime/shared/economy.js');
const { valetFee } = require('../../runtime/shared/valet.js');
const { rows, coefficients, times } = JSON.parse(fs.readFileSync(0, 'utf8'));
const catalog = MODELS.map(({id, style, price, inc8h, fine8h}) => [id, style, price, inc8h, fine8h]);

function quote([style, price, isPrime, boostBps, t, lightMinutes, insured, driftUsed]) {
  const [incomeCoefficient, riskCoefficient] = coefficients[style];
  const inc8h = 100 * Math.round(baseIncomeForPrice(price) * incomeCoefficient / 100);
  const octaves = Math.max(0, Math.log2(price / 32800));
  const ratio = 0.54 + 0.24 * (1 - Math.exp(-0.18 * octaves));
  const fine8h = 10 * Math.round(inc8h * ratio * riskCoefficient / 10);
  const income = parkingIncomeAt(inc8h, boostBps, t, style);
  const { amount, hostFine, report, bountyFine, bounty } = enforcementQuote({
    inc8h, fine8h, style, isPrime, boostBps, parkedMs:t * 60000, lightMinutes, insured, driftUsed,
    reporterIndex:36100, bountyPrice:3600,
  });
  return [
    inc8h, fine8h, income, amount, hostFine, ticketHostReward(hostFine, 0), bountyFine,
    report.fine, report.instantReward, report.poolBasis, report.poolCredit, report.failureFine,
    report.successRate, report.failureRate, report.driftRate,
    bounty.informantFee, bounty.poolBasis, bounty.poolCredit, valetFee(income),
  ];
}

const lights = times.map((t) => daylightMinutes(Date.parse('2026-01-01T00:00:00+08:00') + t * 60000));
process.stdout.write(JSON.stringify({catalog, lights, quotes:rows.map(quote)}));
