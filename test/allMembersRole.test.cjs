const assert = require('node:assert/strict');
const test = require('node:test');
const { Collection, DiscordAPIError, PermissionFlagsBits } = require('discord.js');

const {
  handleAllMembersRoleForNewMember,
  synchronizeAllMembersRole,
} = require('../dist/services/discord/allMembersRole.js');
const { logger } = require('../dist/utils/logger.js');

function collection(entries) {
  return new Collection(entries);
}

function createMember(id, roleIds = []) {
  const addedRoles = [];
  return {
    id,
    user: { tag: `${id}#0001` },
    roles: {
      cache: collection(roleIds.map((roleId) => [roleId, { id: roleId }])),
      add: async (role) => {
        addedRoles.push(role.id);
      },
    },
    addedRoles,
  };
}

test('adds the unique 全員 role to a newly joined member', async () => {
  const role = { id: 'all-role', name: '全員' };
  const member = createMember('new-member');
  member.guild = {
    name: 'テストサーバー',
    roles: {
      cache: collection([[role.id, role]]),
      fetch: async () => collection([[role.id, role]]),
    },
  };

  await handleAllMembersRoleForNewMember(member);

  assert.deepEqual(member.addedRoles, ['all-role']);
});

test('daily sync only adds members missing the 全員 role', async () => {
  const role = { id: 'all-role', name: '全員' };
  const existing = createMember('existing', [role.id]);
  const missingOne = createMember('missing-1');
  const missingTwo = createMember('missing-2');
  const guild = {
    name: 'テストサーバー',
    roles: {
      fetch: async () => collection([[role.id, role]]),
    },
    members: {
      fetch: async () =>
        collection([
          [existing.id, existing],
          [missingOne.id, missingOne],
          [missingTwo.id, missingTwo],
        ]),
    },
  };
  const client = { guilds: { cache: collection([['guild', guild]]) } };

  const result = await synchronizeAllMembersRole(client);

  assert.deepEqual(existing.addedRoles, []);
  assert.deepEqual(missingOne.addedRoles, ['all-role']);
  assert.deepEqual(missingTwo.addedRoles, ['all-role']);
  assert.deepEqual(result, {
    guildCount: 1,
    memberCount: 3,
    addedCount: 2,
    failedCount: 0,
  });
});

test('does not choose arbitrarily when multiple 全員 roles exist', async () => {
  const member = createMember('member');
  const guild = {
    name: 'テストサーバー',
    roles: {
      fetch: async () =>
        collection([
          ['role-1', { id: 'role-1', name: '全員' }],
          ['role-2', { id: 'role-2', name: '全員' }],
        ]),
    },
    members: {
      fetch: async () => collection([[member.id, member]]),
    },
  };
  const client = { guilds: { cache: collection([['guild', guild]]) } };

  const result = await synchronizeAllMembersRole(client);

  assert.deepEqual(member.addedRoles, []);
  assert.equal(result.addedCount, 0);
});

function captureErrors(t) {
  const messages = [];
  t.mock.method(logger, 'error', async (message) => {
    messages.push(message);
  });
  return messages;
}

function discordApiError(code, message, status = 403) {
  return new DiscordAPIError(
    { code, message },
    code,
    status,
    'PUT',
    'https://discord.com/api/v10/guilds/guild-id/members/member-id/roles/role-id',
    {}
  );
}

function createSyncClient(members, { canManageRoles = true, isAboveRole = true } = {}) {
  const role = { id: 'all-role', name: '全員' };
  const guild = {
    name: 'テストサーバー',
    roles: { fetch: async () => collection([[role.id, role]]) },
    members: {
      me: {
        permissions: {
          has: (permission) => permission === PermissionFlagsBits.ManageRoles && canManageRoles,
        },
        roles: { highest: { comparePositionTo: () => (isAboveRole ? 1 : -1) } },
      },
      fetch: async () => collection(members.map((member) => [member.id, member])),
    },
  };
  return { guilds: { cache: collection([['guild', guild]]) } };
}

test('keeps assigning the role to others when some members fail, and logs why', async (t) => {
  const errors = captureErrors(t);
  // 1回の並列数（25人）をまたいでも、後続の付与が続くことを確かめる。
  const members = Array.from({ length: 30 }, (_, index) => createMember(`secret-${index}`));
  const reject = (error) => async () => {
    throw error;
  };
  members[0].roles.add = reject(discordApiError(50013, 'Missing Permissions'));
  members[1].roles.add = reject(discordApiError(50013, 'Missing Permissions'));
  members[1].user.bot = true;
  members[2].roles.add = reject(discordApiError(10007, 'Unknown Member', 404));
  members[2].pending = true;
  members[3].roles.add = reject(
    Object.assign(new Error('connect member-id'), { code: 'ECONNRESET' })
  );

  const result = await synchronizeAllMembersRole(createSyncClient(members));

  assert.deepEqual(result, { guildCount: 1, memberCount: 30, addedCount: 26, failedCount: 4 });
  for (const member of members.slice(4)) assert.deepEqual(member.addedRoles, ['all-role']);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /4人に付与できませんでした/);
  assert.match(errors[0], /code=50013 status=403 \(Missing Permissions\): 2人/);
  assert.match(errors[0], /code=10007 status=404 \(Unknown Member\): 1人/);
  assert.match(errors[0], /Error code=ECONNRESET: 1人/);
  assert.match(errors[0], /Bot 1, 参加手続き中 1/);
  assert.match(errors[0], /ロール管理権限=あり, Bot の最上位ロール=「全員」より上/);
  assert.doesNotMatch(errors[0], /secret-|member-id|guild-id/);
});

test('logs missing bot permission and role order when assignment fails', async (t) => {
  const errors = captureErrors(t);
  const member = createMember('member');
  member.roles.add = async () => {
    throw discordApiError(50013, 'Missing Permissions');
  };

  await synchronizeAllMembersRole(
    createSyncClient([member], { canManageRoles: false, isAboveRole: false })
  );

  assert.match(errors[0], /ロール管理権限=なし, Bot の最上位ロール=「全員」より下か同じ/);
});

test('logs why a guild sync or a new member assignment failed', async (t) => {
  const errors = captureErrors(t);
  const client = createSyncClient([]);
  client.guilds.cache.first().members.fetch = async () => {
    throw discordApiError(50001, 'Missing Access');
  };
  await synchronizeAllMembersRole(client);

  const member = createMember('new-member');
  const role = { id: 'all-role', name: '全員' };
  member.guild = { name: 'テストサーバー', roles: { cache: collection([[role.id, role]]) } };
  member.roles.add = async () => {
    throw discordApiError(50013, 'Missing Permissions');
  };
  await handleAllMembersRoleForNewMember(member);

  assert.match(errors[0], /ロール同期に失敗しました: DiscordAPIError code=50001/);
  assert.match(errors[1], /ロール付与に失敗しました: DiscordAPIError code=50013/);
});
