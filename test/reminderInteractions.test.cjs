const assert = require('node:assert/strict');
const test = require('node:test');

const {
  handleReminderButton,
  handleReminderModal,
} = require('../dist/services/discord/reminderInteractions.js');
const { logger } = require('../dist/utils/logger.js');

const user = { id: 'creator-id' };

async function createDraft(services) {
  const replies = [];
  await handleReminderModal(
    {
      customId: 'remind:modal:1h',
      user,
      guild: {},
      guildId: 'guild-id',
      channelId: 'channel-id',
      channel: { isSendable: () => true, isThread: () => false },
      inGuild: () => true,
      fields: { getTextInputValue: () => '会場予約' },
      deferReply: async () => {},
      editReply: async (payload) => replies.push(payload),
    },
    services
  );
  const customId = replies[0].components[0].components[0].data.custom_id;
  assert.match(customId, /^remind:confirm:/);
  return customId;
}

function createClick(customId) {
  const calls = [];
  return {
    calls,
    interaction: {
      customId,
      user,
      deferUpdate: async () => calls.push(['defer']),
      update: async (payload) => calls.push(['update', payload]),
      editReply: async (payload) => calls.push(['edit', payload]),
    },
  };
}

function createServices(create) {
  return { notion: { reminderService: { canCreate: async () => true, create } } };
}

test('registers a reminder once when the confirm button is pressed repeatedly', async () => {
  const created = [];
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const services = createServices(async (draft) => {
    created.push(draft);
    await gate;
    return draft;
  });
  const customId = await createDraft(services);
  const first = createClick(customId);
  const second = createClick(customId);
  const late = createClick(customId);

  const pending = [
    handleReminderButton(first.interaction, services),
    handleReminderButton(second.interaction, services),
  ];
  release();
  await Promise.all(pending);
  await handleReminderButton(late.interaction, services);

  assert.equal(created.length, 1);
  assert.match(first.calls.at(-1)[1].content, /登録しました/);
  assert.deepEqual(second.calls, [['defer']]);
  assert.deepEqual(late.calls, [['defer']]);
});

test('keeps the draft so that a failed registration can be retried', async (t) => {
  t.mock.method(logger, 'error', async () => {});
  let attempts = 0;
  const services = createServices(async (draft) => {
    attempts++;
    if (attempts === 1) throw new Error('Notion unavailable');
    return draft;
  });
  const customId = await createDraft(services);

  const failed = createClick(customId);
  await handleReminderButton(failed.interaction, services);
  const payload = failed.calls.at(-1)[1];
  assert.match(payload.content, /登録に失敗しました/);
  assert.equal(payload.components[0].components[0].data.custom_id, customId);

  const retried = createClick(customId);
  await handleReminderButton(retried.interaction, services);
  assert.equal(attempts, 2);
  assert.match(retried.calls.at(-1)[1].content, /登録しました/);
});

test('restores the draft without a second reply when the click cannot be acknowledged', async (t) => {
  t.mock.method(logger, 'error', async () => {});
  const created = [];
  const services = createServices(async (draft) => {
    created.push(draft);
    return draft;
  });
  const customId = await createDraft(services);

  const expired = createClick(customId);
  expired.interaction.deferUpdate = async () => {
    throw new Error('Unknown interaction');
  };
  assert.equal(await handleReminderButton(expired.interaction, services), true);
  assert.deepEqual(expired.calls, []);
  assert.deepEqual(created, []);

  const retried = createClick(customId);
  await handleReminderButton(retried.interaction, services);
  assert.equal(created.length, 1);
  assert.match(retried.calls.at(-1)[1].content, /登録しました/);
});

test('shows and offers to cancel all 20 reminders within the Discord message limit', async () => {
  const reminders = Array.from({ length: 20 }, (_, index) => ({
    pageId: `page-${index}`,
    name: '予定',
    message: 'あ'.repeat(500),
    scheduledAt: new Date('2026-08-10T01:00:00.000Z'),
  }));
  const { interaction, calls } = createClick('remind:list');

  await handleReminderButton(interaction, {
    notion: { reminderService: { list: async () => reminders } },
  });

  const { content, components } = calls.at(-1)[1];
  assert.match(content, /\n20\. /);
  assert.ok(content.length <= 2_000, `${content.length} characters`);
  assert.equal(components[0].components[0].options.length, 20);
});
