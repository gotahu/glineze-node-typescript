const assert = require('node:assert/strict');
const test = require('node:test');

const {
  handleReactionCollection,
  removeThreadMembers,
} = require('../dist/services/discord/threadMember.js');
const { logger } = require('../dist/utils/logger.js');

test('starts all thread member removals concurrently and includes partial members', async () => {
  const started = [];
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const thread = {
    members: {
      remove: async (id) => {
        started.push(id);
        await gate;
      },
    },
  };
  const members = new Map([
    ['member-1', { id: 'member-1', partial: false, user: { displayName: 'One' } }],
    ['member-2', { id: 'member-2', partial: true }],
    ['member-3', { id: 'member-3', partial: false, user: { displayName: 'Three' } }],
  ]);

  const removal = removeThreadMembers(thread, members);
  await new Promise((resolve) => globalThis.setImmediate(resolve));

  assert.deepEqual(started.sort(), ['member-1', 'member-2', 'member-3']);
  release();
  await removal;
});

test('contains failures while handling the confirmation message', async (t) => {
  const errors = t.mock.method(logger, 'error', async () => {});
  const listeners = {};
  let deletions = 0;
  const replyMessage = {
    createReactionCollector: () => ({
      on: (event, listener) => {
        listeners[event] = listener;
      },
    }),
    delete: async () => {
      deletions++;
      throw new Error('Unknown Message');
    },
  };
  const thread = {
    send: async () => {
      throw new Error('Missing Access');
    },
    members: { remove: async () => {} },
  };
  await handleReactionCollection(replyMessage, { author: { id: 'author' } }, thread, new Map());

  await listeners.collect();
  assert.equal(errors.mock.callCount(), 1);
  await listeners.end(new Map(), 'time');
  assert.equal(errors.mock.callCount(), 2);
  await listeners.end(new Map(), 'messageDelete');
  assert.equal(deletions, 1);
});
