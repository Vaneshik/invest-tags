import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/telegram/app.mjs';
import { registerMenu } from '../src/telegram/menu.mjs';

const user = { id: 33, first_name: 'Лёша' };
const privateChat = { type: 'private', id: user.id };
const group = { type: 'supergroup', id: -90 };
const origin = 'https://example.test';
const connected = {
  history: [{ time: Date.now() }],
  twr: [2, 5],
  ids: ['private-account'],
  published: 'М+2% Г+5%',
};

function fixture(data, withLuna = false) {
  const sent = [];
  const app = createApp({
    db: {
      get: id => {
        assert.equal(id, user.id);
        return data;
      },
    },
    origin,
    withLuna,
    username: 'TestBot',
    chatId: String(group.id),
    makeClient: () => assert.fail('Navigation must not fetch the portfolio'),
    tg: async (method, body) => {
      if (method === 'getChatMember') return { status: 'member' };
      assert.equal(method, 'sendMessage');
      sent.push(body);
    },
  });
  return async (text, chat = privateChat) => {
    const message = { text, chat, from: user, message_id: 7 };
    if (chat.type === 'private') await app.privateMessage(message);
    else await app.groupMessage(message);
    assert.equal(sent.length, 1);
    return sent.pop();
  };
}

test('both language menus expose the game in DMs and in the bound group only', async () => {
  const menus = [];
  await registerMenu(async (method, body) => {
    if (method === 'setMyCommands') menus.push(body);
  }, String(group.id));
  assert.equal(menus.length, 4);
  for (const { scope, commands } of menus) {
    const names = commands.map(c => c.command);
    assert.equal(names[0], 'info');
    assert.equal(new Set(names).size, names.length);
    for (const key of ['quiz', 'top', 'badges']) assert.ok(names.includes(key));
    if (scope.type === 'chat') {
      assert.equal(scope.chat_id, String(group.id));
      for (const key of ['connect', 'status', 'tokens', 'income']) assert.ok(!names.includes(key));
    } else assert.equal(scope.type, 'all_private_chats');
  }
});

test('a guest and a connected participant can reach the game in one tap', async () => {
  for (const data of [undefined, connected]) {
    const send = fixture(data);
    for (const command of ['/start', '/info']) {
      const { text, reply_markup, protect_content } = await send(command);
      assert.equal(protect_content, true);
      const rows = reply_markup.inline_keyboard;
      assert.equal(rows.length, 2);
      assert.deepEqual(
        rows[0].map(b => b.callback_data),
        ['g:top:all:0', 'g:card']
      );
      assert.ok(rows.every(row => row.length === 2));
      if (command === '/start') assert.match(text, /\/quiz/);
      if (!data) assert.equal(rows[1][0].web_app.url, origin + '/app');
      else if (command === '/start') assert.equal(rows[1][1].callback_data, 'page:0');
      else assert.equal(rows[1][0].callback_data, 'g:money');
    }
  }
});

test('only the configured group advertises Hamster and help discloses what goes to AI', async () => {
  for (const enabled of [true, false]) {
    const menus = [];
    await registerMenu(
      async (method, body) => {
        if (method === 'setMyCommands') menus.push(body);
      },
      String(group.id),
      true,
      enabled
    );
    for (const { scope, commands } of menus) {
      assert.equal(commands.find(c => c.command === 'quiz').description, '🔮 Прогноз на 15 минут');
      const names = commands.map(c => c.command);
      assert.ok(!names.includes('luna'));
      if (enabled && scope.type === 'chat') assert.deepEqual(names.slice(-2), ['news', 'hamster']);
      else assert.ok(!names.includes('hamster'));
    }
    for (const data of [undefined, connected]) {
      const send = fixture(data, enabled);
      const { text } = await send('/help');
      if (enabled) assert.match(text, /В группе.*\/hamster.*Хомяк,.*ИИ уйдут вопрос и одно сообщение/);
      else assert.doesNotMatch(text, /\/hamster|Хомяк/);
      assert.ok(!text.includes('/news'));
    }
  }
});

test('group profile opens the viewer’s own game via static links and never exposes portfolio controls', async () => {
  const send = fixture(connected);
  const profile = await send('/info', group);
  assert.deepEqual(profile.reply_markup.inline_keyboard, [
    [
      { text: 'Топ', url: 'https://t.me/TestBot?start=top' },
      { text: 'Мои ачивки', url: 'https://t.me/TestBot?start=badges' },
    ],
  ]);
  assert.doesNotMatch(JSON.stringify(profile), /private-account|g:money|web_app|example\.test/);
});
