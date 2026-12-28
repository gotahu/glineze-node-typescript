import { DiscordAPIError, Guild, GuildMember, RESTJSONErrorCodes } from 'discord.js';
import { logger } from '../../utils/logger';

/** 管理系の操作を許可するロール名。 */
const ADMIN_ROLE_NAMES: ReadonlySet<string> = new Set(['運営', '事務', '技術']);

export function isAdminRoleName(name: string | undefined): boolean {
  return name !== undefined && ADMIN_ROLE_NAMES.has(name);
}

export function hasAdminRole(member: Pick<GuildMember, 'roles'>): boolean {
  return [...member.roles.cache.values()].some((role) => isAdminRoleName(role.name));
}

/** unavailable は、Discord の障害などで調べられなかったことを表す。権限がないものとして扱う。 */
export type GuildAdminCheck = 'admin' | 'not-admin' | 'unavailable';

/** ユーザーがサーバーの管理ロールを持つか調べる。退出済みのユーザーは持たないものとして扱う。 */
export async function checkGuildAdmin(guild: Guild, userId: string): Promise<GuildAdminCheck> {
  try {
    return hasAdminRole(await guild.members.fetch(userId)) ? 'admin' : 'not-admin';
  } catch (error) {
    if (
      error instanceof DiscordAPIError &&
      (error.code === RESTJSONErrorCodes.UnknownMember ||
        error.code === RESTJSONErrorCodes.UnknownUser)
    ) {
      return 'not-admin';
    }
    logger.error(`ユーザー ${userId} の管理ロールを確認できませんでした`, { error });
    return 'unavailable';
  }
}
