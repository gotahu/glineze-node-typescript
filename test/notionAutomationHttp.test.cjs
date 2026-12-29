const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { once } = require('node:events');
const test = require('node:test');
const { DiscordAPIError } = require('discord.js');

const DATABASE_ID = '11111111-1111-1111-1111-111111111111';
const TOKEN = 'webhook-verification-token';

Object.assign(globalThis.process.env, {
  PORT: '0',
  NOTION_AUTOMATION_ENABLED: 'true',
  NOTION_AUTOMATION_VERIFICATION_TOKEN: TOKEN,
  NOTION_AUTOMATION_ALLOWED_AUTOMATION_IDS: 'automation',
  NOTION_AUTOMATION_ALLOWED_ACTION_IDS: 'action',
  NOTION_AUTOMATION_ALLOWED_DATABASE_IDS: DATABASE_ID,
});

const { config } = require('../dist/config.js');
const { WebServerService } = require('../dist/services/webapi/webServerService.js');
const { logger } = require('../dist/utils/logger.js');

test('returns an error for a failed payment notification and accepts the retry', async (t) => {
  t.mock.method(logger, 'error', async () => {});
  config.notionConfigs.set('shukin_databaseid', DATABASE_ID);
  t.after(() => config.notionConfigs.clear());
  let memberLookups = 0;
  let sends = 0;
  const send = async () => {
    if (++sends > 1) {
      throw new DiscordAPIError({ code: 50007, message: 'refused' }, 50007, 403, 'POST', 'url', {});
    }
  };
  const parent = { type: 'data_source_id', data_source_id: 'source', database_id: DATABASE_ID };
  const webServer = new WebServerService({
    notion: {
      client: {
        pages: {
          retrieve: async ({ page_id }) =>
            page_id === 'page'
              ? {
                  id: 'page',
                  parent,
                  properties: { 団員: { type: 'relation', relation: [{ id: 'm' }] } },
                }
              : { id: page_id },
        },
      },
      memberService: {
        retrieveGlanzeMemberFromNotionPage: async () => {
          if (++memberLookups === 1) throw new Error('Notion unavailable');
          return { name: '団員A', discordUserId: 'user' };
        },
      },
      shukinService: { extractShukinInfo: async () => [], formatShukinStatusMessage: () => '状況' },
    },
    discord: { client: { users: { fetch: async () => ({ send }) } } },
  });
  t.after(async () => webServer.stop());
  if (!webServer.server.listening) await once(webServer.server, 'listening');

  const post = (data, eventId = 'event-1') => {
    const body = JSON.stringify({
      source: {
        type: 'automation',
        automation_id: 'automation',
        action_id: 'action',
        event_id: eventId,
        attempt: 1,
      },
      data,
    });
    const signature = createHmac('sha256', TOKEN).update(body).digest('hex');
    return globalThis.fetch(`http://127.0.0.1:${webServer.server.address().port}/automation`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-notion-signature': `sha256=${signature}` },
      body,
    });
  };

  assert.equal((await post({})).status, 400);
  assert.equal((await post({ id: 'page' })).status, 500);
  assert.equal((await post({ id: 'page' })).status, 200, 'a failed event can be retried');
  assert.equal((await post({ id: 'page' })).status, 200, 'a processed event is ignored');
  assert.equal(memberLookups, 2);

  assert.equal((await post({ id: 'page' }, 'event-2')).status, 200, 'a refused DM is consumed');
  assert.equal((await post({ id: 'page' }, 'event-2')).status, 200);
  assert.equal(memberLookups, 3, 'a refused DM is not processed again');
});
