import { DiscordAPIError, RESTJSONErrorCodes } from 'discord.js';
import {
  GlanzeMember,
  NotionAutomationWebhookEvent,
  Services,
  ShukinInfo,
} from '../../../types/types';
import { logger } from '../../../utils/logger';
import { getRelationPropertyValue } from '../../../utils/notionUtils';
import { ShukinStatusMissingError } from '../shukinService';

/** 再送しても成功しない Discord のエラー。 */
const PERMANENT_DISCORD_ERRORS: ReadonlySet<number | string> = new Set([
  RESTJSONErrorCodes.CannotSendMessagesToThisUser,
  RESTJSONErrorCodes.UnknownUser,
]);

/** Notion の入力を直すまで、再送しても成功しない不備。 */
class UndeliverableShukinError extends Error {}

/**
 * 一時的な障害は例外で伝え、Notion から再送できるようにする。
 * 再送しても直らない失敗は、再送が続かないよう、ログに残して処理済みにする。
 */
export async function processShukinStatusChange(
  event: NotionAutomationWebhookEvent,
  services: Services
): Promise<void> {
  logger.info('handleShukinAutomation: start');
  try {
    await notifyMemberOfShukinStatus(event, services);
  } catch (error) {
    if (!isPermanentError(error)) throw error;
    logger.error(
      `集金状況を通知できませんでした。再送しても解消しないため、処理を終えます（ページ: ${event.data.id}）`,
      { error }
    );
    return;
  }
  logger.info('handleShukinAutomation: success');
}

function isPermanentError(error: unknown): boolean {
  return (
    error instanceof UndeliverableShukinError ||
    error instanceof ShukinStatusMissingError ||
    (error instanceof DiscordAPIError && PERMANENT_DISCORD_ERRORS.has(error.code))
  );
}

async function notifyMemberOfShukinStatus(
  event: NotionAutomationWebhookEvent,
  services: Services
): Promise<void> {
  const { notion } = services;
  const { memberService, shukinService } = notion;

  // 団員のページを取得
  const [memberPage] = await getRelationPropertyValue(notion.client, event.data, '団員');
  if (!memberPage) {
    throw new UndeliverableShukinError('団員が紐付いていません');
  }
  const member = await memberService.retrieveGlanzeMemberFromNotionPage(memberPage);
  if (!member.discordUserId.trim()) {
    throw new UndeliverableShukinError(`団員 ${member.name} の Discord ユーザーIDが未設定です`);
  }

  // 集金状況を取得
  const shukinInfo = await shukinService.extractShukinInfo(event.data);

  // 集金状況を通知
  await notifyShukinStatusToDiscordMember({ member, shukinInfo, services });
}

async function notifyShukinStatusToDiscordMember({
  member,
  shukinInfo,
  services,
}: {
  member: GlanzeMember;
  shukinInfo: ShukinInfo[];
  services: Services;
}) {
  const { discord, notion } = services;
  const { shukinService } = notion;

  const message =
    '集金状況が更新されました。\n' +
    shukinService.formatShukinStatusMessage(member.name, shukinInfo);
  const discordMember = await discord.client.users.fetch(member.discordUserId);

  if (!discordMember) {
    throw new Error(`Discord member not found for user: ${member.name}`);
  }

  await discordMember.send(message);
}
