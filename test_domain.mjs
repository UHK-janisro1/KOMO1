import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createCase,
  transition,
  overdue,
  alertsFor,
  canClose,
  addBusinessDays,
  RuleError,
  actionsFor,
} from './domain.mjs';

const input = {
  contact: 'demo@example.invalid',
  model: 'Demo TV 55',
  serial: 'SN-1001',
  fault: 'Nejde obraz',
  preferredSolution: 'REFUND',
  documentConfirmed: true,
};
const now = '2026-10-20T08:00:00.000Z';
const fresh = (extra = {}) => createCase({ ...input, ...extra }, { id: 'TEST', now });
const go = (c, a, p = {}, r = 'hotline', t = now) => transition(c, a, p, r, t);
const received = (extra = {}) =>
  go(go(go(fresh(extra), 'accept'), 'schedule', { note: 'Objednaný svoz' }), 'receive', {}, 'opravar');
const assessed = (extra = {}) =>
  go(go(received(extra), 'match', {}, 'opravar'), 'diagnose', { note: 'Závada desky' }, 'opravar');

test('Happy Path: běžná oprava od založení po uzavření a předání na sklad', () => {
  let c = assessed();
  c = go(c, 'repairChoice', {}, 'opravar');
  c = go(c, 'repaired', {}, 'opravar');
  c = go(c, 'pass', {}, 'opravar');
  assert.equal(c.state, 'SEND_AGREEMENT');
  assert.equal(c.flags.functionOK, true);

  c = go(c, 'agreeSending', { note: 'Odeslání ve středu' });
  assert.equal(c.state, 'READY_CLOSE');
  c = go(c, 'close');
  assert.equal(c.state, 'WAIT_WAREHOUSE');
  assert.ok(alertsFor(c, 'opravar', now).some(a => a.includes('sklad')));

  c = go(c, 'warehouse', {}, 'opravar');
  assert.equal(c.state, 'CLOSED');
  assert.equal(c.flags.hotlineClosed, true);
  assert.equal(c.flags.warehouse, true);
});

test('Problém 1 (Triáž / Eliminace): jasný překlep v S/N upraví opravář sám bez hotline', () => {
  let c = received();
  c = go(c, 'fixSerial', { serial: 'SN-1002' }, 'opravar');
  assert.equal(c.serial, 'SN-1002');
  assert.equal(c.state, 'DIAGNOSIS');
  assert.equal(alertsFor(c, 'hotline', now).length, 0);
});

test('Problém 1 (Automatizace): větší nesoulad upozorní hotline a výsledek se vrátí opraváři', () => {
  let c = received();
  c = go(c, 'mismatch', { note: 'Jiný model TV' }, 'opravar');
  assert.equal(c.state, 'MISMATCH');
  assert.ok(alertsFor(c, 'hotline', now).some(a => a.includes('nesoulad')));

  c = go(c, 'resolve', { choice: 'continue', note: 'Zákazník souhlasí s diagnostikou' });
  assert.equal(c.state, 'DIAGNOSIS');
  assert.ok(alertsFor(c, 'opravar', now).some(a => a.includes('Výsledek z hotline')));
});

test('Problém 2 (T02b): svoz nastaví lhůtu 4 pracovních dnů a po ní upozorní hotline', () => {
  // 2026-10-20 je úterý -> +4 pracovní dny = pondělí 2026-10-26
  const due = addBusinessDays(now, 4);
  assert.equal(due.slice(0, 10), '2026-10-26');

  let c = go(go(fresh(), 'accept'), 'schedule', { note: 'Svoz objednán' });
  assert.equal(c.state, 'PICKUP');
  assert.equal(overdue(c, '2026-10-23T12:00:00.000Z'), false);
  assert.equal(overdue(c, '2026-10-27T09:00:00.000Z'), true);
  assert.ok(alertsFor(c, 'hotline', '2026-10-27T09:00:00.000Z').some(a => a.includes('4 pracovní dny')));

  c = go(c, 'receive', {}, 'opravar');
  assert.equal(overdue(c, '2026-10-27T09:00:00.000Z'), false);
});

test('Problém 2 (T02a): čekání na doplnění podkladů po termínu upozorní hotline', () => {
  let c = go(fresh(), 'requestMore', { reason: 'Nečitelná účtenka', due: '2026-10-22T10:00:00.000Z' });
  assert.equal(c.state, 'WAITING');
  assert.equal(overdue(c, '2026-10-21T10:00:00.000Z'), false);
  assert.equal(overdue(c, '2026-10-23T10:00:00.000Z'), true);
  c = go(c, 'resume', { note: 'Účtenka doručena' });
  assert.equal(c.state, 'REVIEW');
  assert.equal(c.waiting, null);
});

test('Problém 3 (T03 + Paralelizace): předem vybrané vrácení peněz nebo dostupná výměna běží souběžně bez A16', () => {
  let c = assessed({ preferredSolution: 'REFUND' });
  c = go(c, 'otherChoice', {}, 'opravar');
  assert.equal(c.state, 'OTHER_PARALLEL');

  // Opravář může předat na sklad dřív než hotline uzavře
  c = go(c, 'warehouse', {}, 'opravar');
  assert.equal(c.state, 'OTHER_PARALLEL');
  assert.equal(c.flags.warehouse, true);

  c = go(c, 'close');
  assert.equal(c.state, 'CLOSED');

  // Stejně funguje i dostupná výměna za jiný kus v opačném pořadí (nejdřív hotline, pak sklad)
  let c2 = assessed({ preferredSolution: 'EXCHANGE' });
  c2 = go(c2, 'otherChoice', { exchangeUnavailable: false }, 'opravar');
  assert.equal(c2.state, 'OTHER_PARALLEL');
  c2 = go(c2, 'close');
  assert.equal(c2.state, 'OTHER_PARALLEL');
  c2 = go(c2, 'warehouse', {}, 'opravar');
  assert.equal(c2.state, 'CLOSED');
});

test('Problém 3 (sporný případ): nedostupná výměna jde přes domluvu na hotline a pokyn na sklad až po uzavření', () => {
  let c = assessed({ preferredSolution: 'EXCHANGE' });
  c = go(c, 'otherChoice', { exchangeUnavailable: true }, 'opravar');
  assert.equal(c.state, 'OTHER_AGREEMENT');
  assert.throws(() => go(c, 'warehouse', {}, 'opravar'), RuleError);

  c = go(c, 'agreeOther', { note: 'Domluveno vrácení peněz místo výměny' });
  assert.equal(c.state, 'READY_CLOSE');
  c = go(c, 'close');
  assert.equal(c.state, 'WAIT_WAREHOUSE');
  assert.ok(alertsFor(c, 'opravar', now).some(a => a.includes('sklad')));

  c = go(c, 'warehouse', {}, 'opravar');
  assert.equal(c.state, 'CLOSED');
});

test('Neúspěšná kontrola funkčnosti vrací případ zpět na posouzení opravy', () => {
  let c = go(go(assessed(), 'repairChoice', {}, 'opravar'), 'repaired', {}, 'opravar');
  c = go(c, 'fail', { note: 'Závada trvá' }, 'opravar');
  assert.equal(c.state, 'ASSESSMENT');
  assert.equal(c.flags.functionOK, false);
});

test('Zamítnutí požadavku uzavře případ rovnou bez svozu', () => {
  let c = go(fresh(), 'reject', { note: 'Po záruce' });
  assert.equal(c.state, 'REJECTED');
  assert.throws(() => go(c, 'schedule', { note: 'Svoz' }), RuleError);
  c = go(c, 'close');
  assert.equal(c.state, 'CLOSED');
  assert.deepEqual(actionsFor(c), []);
});

test('Ochrana vstupu, rolí a pravidel uzavření', () => {
  assert.throws(() => fresh({ serial: '  ' }), RuleError);
  assert.throws(() => fresh({ documentConfirmed: false }), RuleError);
  const c = fresh();
  assert.throws(() => go(c, 'accept', {}, 'opravar'), /Hotline/);
  assert.throws(() => go(received(), 'match', {}, 'hotline'), /Opravář/);
  assert.ok(canClose(c) !== null);
});
