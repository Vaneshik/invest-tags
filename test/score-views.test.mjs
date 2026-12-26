import test from 'node:test';
import assert from 'node:assert/strict';
import { award, standings } from '../src/quiz/score.mjs';
import {
  active,
  card,
  collection,
  myScore,
  pollBody,
  portfolio,
  publicProfile,
  result,
  rules,
  top,
} from '../src/quiz/views.mjs';

const now = Date.parse('2026-12-22T12:00:00Z');
const minute = 60000;
const round = { kind: 'market', close: now, options: ['Вниз', 'Вбок', 'Вверх'] };
function play(players, id, hit, extra) {
  const votes = { [id]: { name: 'Игрок ' + id, choice: hit ? 2 : 0 } };
  return award(players, { ...round, ...extra, votes }, 2);
}
const actions = view => view.rows.flat().map(b => b.callback_data);

test('one correct pick in a group of three is enough for the solo badge', () => {
  const votes = {
    1: { name: 'А', choice: 1 },
    2: { name: 'Б', choice: 0 },
  };
  const q = { kind: 'market', close: now, options: ['A', 'B', 'C'], votes };
  const players = {};
  award(players, q, 1);
  assert.ok(!players[1].badges.includes('solo'));
  votes[3] = { name: 'В', choice: 1 };
  award(players, q, 1);
  assert.ok(!players[1].badges.includes('solo'));
  votes[3].choice = 2;
  assert.equal(award(players, q, 1).highlight.k, 'solo');
  assert.match(card(players, 1, now).text, /единственное попадание при 3\+ игроках/);
  assert.ok(!players[2].badges.includes('solo'));
});

test('one finished forecast gives a place immediately and ties share it across pages', () => {
  const players = {};
  assert.match(top(players, 'all', now).text, /\/quiz/);
  for (let i = 0; i < 5; i++) play(players, 1, false);
  for (let i = 2; i <= 12; i++) play(players, i, true);
  for (const period of ['all', 'month']) {
    const list = standings(players, period, now);
    assert.deepEqual(
      list.map(r => r.rank),
      [...Array(11).fill(1), 12]
    );
    const board = top(players, period, now);
    assert.match(board.text, /1\. Игрок \d+ · \+2 · 1\/1/);
    assert.ok(!board.icons.includes('👑'));
    assert.ok(actions(board).includes('g:top:' + period + ':1'));
    const page = top(players, period, now, 1);
    assert.match(page.text, /1\. Игрок \d+ · \+2 · 1\/1/);
    assert.match(page.text, /12\. Игрок 1 · -5 · 0\/5/);
  }
  assert.match(myScore(players, 2, now), /№1 · \+2 очк\./);
  assert.match(card(players, 1, now).text, /№12 · -5 очк\./);
});

test('the crown requires five forecasts and moves with the visible all-time leaders', () => {
  const players = {};
  for (let i = 0; i < 4; i++) play(players, 1, true);
  assert.doesNotMatch(collection(false, players, 1, now).text, /✓ Хозяин стакана/);
  assert.doesNotMatch(JSON.stringify(publicProfile(players, 1, now)), /Хозяин стакана/);
  play(players, 1, true);
  assert.match(card(players, 1, now).text, /Хозяин стакана · №1 в общем топе/);
  assert.equal(top(players, 'all', now).icons.filter(x => x === '👑').length, 1);
  assert.ok(!top(players, 'month', now).icons.includes('👑'));
  for (let i = 0; i < 5; i++) play(players, 2, true);
  assert.equal(top(players, 'all', now).icons.filter(x => x === '👑').length, 2);
  play(players, 2, true);
  assert.doesNotMatch(card(players, 1, now).text, /Хозяин стакана/);
  players[2].hidden = true;
  assert.match(card(players, 1, now).text, /Хозяин стакана/);
  assert.doesNotMatch(top(players, 'all', now).text, /Игрок 2/);
  assert.deepEqual(publicProfile(players, 2, now), []);
  assert.match(myScore(players, 2, now), /Место скрыто/);
  assert.ok(!players[1].badges.includes('leader'));
});

test('the private scorecard has one actionable goal and keeps archived badges outside the nine', () => {
  const players = {};
  assert.match(card(players, 1, now).text, /0\/9 ачивок[\s\S]*\/quiz[\s\S]*первый верный прогноз/);
  play(players, 1, true);
  play(players, 1, true);
  players[1].badges.push('news');
  const page = card(players, 1, now);
  assert.match(page.text, /Прогнозы · 1\/9/);
  assert.match(page.text, /Первый тик · первый верный прогноз/);
  assert.match(page.text, /Цель · Три зелёных · 2\/3 попаданий подряд/);
  assert.deepEqual(actions(page), ['g:all', 'g:money', 'g:rules', 'home']);
  const popup = myScore(players, 1, now);
  assert.match(popup, /№1 · \+4 очк\.[\s\S]*Три зелёных · 2\/3/);
  assert.ok(popup.length <= 190);
  const catalog = collection(false, players, 1, now);
  assert.match(catalog.text, /✓ Первый тик/);
  assert.match(catalog.text, /Старожил Мосбиржи · 2\/25 попаданий/);
  assert.match(catalog.text, /Хозяин стакана · 2\/5 прогнозов/);
  assert.doesNotMatch(catalog.text, /✓ Три зелёных/);
  assert.doesNotMatch(collection(false).text, /✓|1\/9|2\/25|Игрок|TWR/);
  play(players, 1, false);
  play(players, 2, true);
  play(players, 2, true);
  assert.match(myScore(players, 1, now), /Цель · Три зелёных · 0\/3/);
  play(players, 1, false);
  assert.match(myScore(players, 1, now), /Цель · Камбэк/);
  play(players, 1, true);
  assert.match(collection(false, players, 1, now).text, /✓ Камбэк/);
});

test('portfolio conditions and sharing controls stay on the private portfolio tab', () => {
  const state = { revision: 'x', earned: ['coupon', 'green'], secret: 'PRIVATE' };
  const own = portfolio(state);
  assert.match(own.text, /2\/7 · только тебе/);
  assert.match(own.text, /Купонщик · За 30 дней пришли купоны/);
  assert.deepEqual(actions(own), ['g:info-on', 'g:choose', 'g:conditions', 'g:card']);
  assert.ok(actions(portfolio({ ...state, shared: true })).includes('g:info-off'));
  assert.ok(actions(portfolio({ shared: true, unavailable: true })).includes('g:info-off'));
  const catalog = collection(true, {}, 1, now, state.earned);
  assert.match(catalog.text, /2\/7/);
  assert.match(catalog.text, /✓ Двойной плюс · TWR/);
  assert.doesNotMatch(catalog.text, /✓ Рантье/);
  assert.doesNotMatch(JSON.stringify([own, catalog]), /PRIVATE/);
  assert.doesNotMatch(collection(true, {}, 1, now, { unavailable: true }).text, /0\/7|✓/);
  assert.match(portfolio().text, /\/connect/);
});

test('first award is explained in the result and profile without moving the proof', () => {
  const players = {};
  const stats = play(players, 1, true);
  const summary = result(round, { win: 2, proof: 'Факт' }, stats);
  assert.deepEqual(summary.text.split('\n').slice(0, 2), ['Вверх', 'Факт']);
  assert.match(summary.text, /Игрок 1 · «Первый тик» · первый верный прогноз/);
  assert.match(JSON.stringify(publicProfile(players, 1, now)), /Первый тик · первый верный прогноз/);
  players[1].hidden = true;
  play(players, 1, true);
  const hidden = play(players, 1, true);
  assert.deepEqual(hidden.winners, []);
  assert.equal(hidden.highlight, undefined);
  assert.doesNotMatch(result(round, { win: 2, proof: 'Факт' }, hidden).text, /Игрок 1/);
});

test('pending rounds keep the original close and check times after a change of duration', () => {
  assert.match(rules.text, /30 минут.*15 минут/);
  for (const minutes of [15, 30]) {
    const q = {
      ...round,
      question: 'Сбер через ' + minutes + ' минут?',
      note: 'Мосбиржа',
      symbols: ['SBER'],
      check: now + (minutes + 17) * minute,
      votes: { 1: { name: 'Игрок 1', choice: 2 } },
    };
    assert.equal(pollBody(q).question, '🔮 ' + q.question);
    const check = '15:' + (minutes + 17) + ' МСК';
    assert.equal(active(q, now), 'Итог после ' + check);
    assert.ok(JSON.stringify(publicProfile({}, 1, now, q)).includes(check));
    assert.equal(active(q, q.check), 'Ждём данные');
  }
});
