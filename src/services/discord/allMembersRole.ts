import {
  Client,
  Collection,
  DiscordAPIError,
  Guild,
  GuildMember,
  PermissionFlagsBits,
  Role,
  Snowflake,
} from 'discord.js';
import { logger } from '../../utils/logger';

export const ALL_MEMBERS_ROLE_NAME = '全員';
const ROLE_SYNC_BATCH_SIZE = 25;
const ROLE_ASSIGNMENT_REASON = '「全員」ロールのメンバー同期';

export type AllMembersRoleSyncResult = {
  guildCount: number;
  memberCount: number;
  addedCount: number;
  failedCount: number;
};

function selectAllMembersRole(
  guild: Guild,
  roles: Collection<Snowflake, Role>,
  logFailure = true
): Role | undefined {
  const matches = roles.filter((role) => role.name === ALL_MEMBERS_ROLE_NAME);
  if (matches.size === 1) return matches.first();
  if (!logFailure) return undefined;

  if (matches.size === 0) {
    logger.error(
      `Discord サーバー ${guild.name} に「${ALL_MEMBERS_ROLE_NAME}」ロールがありません。`
    );
  } else {
    logger.error(
      `Discord サーバー ${guild.name} に「${ALL_MEMBERS_ROLE_NAME}」ロールが複数あるため、同期を中止しました。`
    );
  }
  return undefined;
}

export async function resolveAllMembersRole(guild: Guild): Promise<Role | undefined> {
  const roles = await guild.roles.fetch();
  return selectAllMembersRole(guild, roles);
}

/**
 * 失敗の理由をログ用の短い文字列にする。
 * リクエストの URL にはサーバーとメンバーの ID が含まれるため、種類とコードだけを取り出す。
 */
function describeFailure(error: unknown): string {
  if (error instanceof DiscordAPIError) {
    return `DiscordAPIError code=${error.code} status=${error.status} (${error.message})`;
  }
  if (!(error instanceof Error)) return '不明なエラー';

  const { code, status } = error as Error & { code?: unknown; status?: unknown };
  return [
    error.name,
    code === undefined ? '' : `code=${code}`,
    status === undefined ? '' : `status=${status}`,
  ]
    .filter(Boolean)
    .join(' ');
}

/** 付与の前提になる、Bot 側の権限とロールの順位をログ用に示す。 */
function describeBotCapability(guild: Guild, role: Role): string {
  const me = guild.members.me;
  if (!me) return 'Bot の権限=不明';
  const canManageRoles = me.permissions.has(PermissionFlagsBits.ManageRoles);
  const isAboveRole = me.roles.highest.comparePositionTo(role) > 0;
  return `Bot のロール管理権限=${canManageRoles ? 'あり' : 'なし'}, Bot の最上位ロール=「${ALL_MEMBERS_ROLE_NAME}」より${isAboveRole ? '上' : '下か同じ'}`;
}

function logAssignmentFailures(
  guild: Guild,
  role: Role,
  failures: { member: GuildMember; error: unknown }[]
): void {
  const reasonCounts = new Map<string, number>();
  for (const { error } of failures) {
    const reason = describeFailure(error);
    reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1);
  }
  const reasons = [...reasonCounts].map(([reason, count]) => `${reason}: ${count}人`).join(' / ');
  const botCount = failures.filter(({ member }) => member.user.bot).length;
  const pendingCount = failures.filter(({ member }) => member.pending).length;

  logger.error(
    `「${ALL_MEMBERS_ROLE_NAME}」ロールを${failures.length}人に付与できませんでした: server=${guild.name}, 理由=[${reasons}], 失敗した人の内訳=[Bot ${botCount}, 参加手続き中 ${pendingCount}], ${describeBotCapability(guild, role)}`
  );
}

async function assignRole(member: GuildMember, role: Role): Promise<boolean> {
  if (member.roles.cache.has(role.id)) return false;
  await member.roles.add(role, ROLE_ASSIGNMENT_REASON);
  return true;
}

/** 新規参加者へ「全員」ロールを付与する。失敗はイベントループへ伝播させない。 */
export async function handleAllMembersRoleForNewMember(member: GuildMember): Promise<void> {
  try {
    const cachedRole = selectAllMembersRole(member.guild, member.guild.roles.cache, false);
    const role = cachedRole ?? (await resolveAllMembersRole(member.guild));
    if (!role) return;

    if (await assignRole(member, role)) {
      logger.info(
        `新規参加メンバー ${member.user.tag} に「${ALL_MEMBERS_ROLE_NAME}」ロールを付与しました。`
      );
    }
  } catch (error) {
    logger.error(
      `新規参加メンバー ${member.user.tag} への「${ALL_MEMBERS_ROLE_NAME}」ロール付与に失敗しました: ${describeFailure(error)}`,
      { error }
    );
  }
}

async function synchronizeGuild(
  guild: Guild
): Promise<Omit<AllMembersRoleSyncResult, 'guildCount'>> {
  const role = await resolveAllMembersRole(guild);
  if (!role) return { memberCount: 0, addedCount: 0, failedCount: 0 };

  const members = await guild.members.fetch();
  const missingMembers = [...members.values()].filter((member) => !member.roles.cache.has(role.id));
  let addedCount = 0;
  const failures: { member: GuildMember; error: unknown }[] = [];

  // Discord.js のレート制御に任せつつ、全件直列より速く、無制限な同時要求にもならないようにする。
  for (let index = 0; index < missingMembers.length; index += ROLE_SYNC_BATCH_SIZE) {
    const batch = missingMembers.slice(index, index + ROLE_SYNC_BATCH_SIZE);
    const results = await Promise.allSettled(batch.map((member) => assignRole(member, role)));
    results.forEach((result, offset) => {
      if (result.status === 'fulfilled' && result.value) addedCount++;
      if (result.status === 'rejected') {
        failures.push({ member: batch[offset], error: result.reason });
      }
    });
  }
  const failedCount = failures.length;

  logger.info(
    `「${ALL_MEMBERS_ROLE_NAME}」ロールを同期しました: server=${guild.name}, members=${members.size}, added=${addedCount}, failed=${failedCount}`
  );
  if (failedCount > 0) logAssignmentFailures(guild, role, failures);
  return { memberCount: members.size, addedCount, failedCount };
}

/** Bot が参加している全サーバーで「全員」ロールの不足メンバーを補完する。 */
export async function synchronizeAllMembersRole(client: Client): Promise<AllMembersRoleSyncResult> {
  const result: AllMembersRoleSyncResult = {
    guildCount: client.guilds.cache.size,
    memberCount: 0,
    addedCount: 0,
    failedCount: 0,
  };

  for (const guild of client.guilds.cache.values()) {
    try {
      const guildResult = await synchronizeGuild(guild);
      result.memberCount += guildResult.memberCount;
      result.addedCount += guildResult.addedCount;
      result.failedCount += guildResult.failedCount;
    } catch (error) {
      result.failedCount++;
      logger.error(
        `Discord サーバー ${guild.name} の「${ALL_MEMBERS_ROLE_NAME}」ロール同期に失敗しました: ${describeFailure(error)}`,
        {
          error,
        }
      );
    }
  }

  return result;
}
