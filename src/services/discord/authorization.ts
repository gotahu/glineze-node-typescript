import { Guild, GuildMember } from 'discord.js';

/** 管理系の操作を許可するロール名。 */
const ADMIN_ROLE_NAMES: ReadonlySet<string> = new Set(['運営', '事務', '技術']);

export function isAdminRoleName(name: string | undefined): boolean {
  return name !== undefined && ADMIN_ROLE_NAMES.has(name);
}

export function hasAdminRole(member: Pick<GuildMember, 'roles'>): boolean {
  return [...member.roles.cache.values()].some((role) => isAdminRoleName(role.name));
}

/** ユーザーがサーバーの管理ロールを持つか調べる。退出済みのユーザーは持たないものとして扱う。 */
export async function isGuildAdmin(guild: Guild, userId: string): Promise<boolean> {
  const member = await guild.members.fetch(userId).catch(() => null);
  return member !== null && hasAdminRole(member);
}
