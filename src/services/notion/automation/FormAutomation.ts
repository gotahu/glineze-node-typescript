import { PageObjectResponse } from '@notionhq/client/build/src/api-endpoints';
import { NotionAutomationWebhookEvent, Services } from '../../../types/types';
import { logger } from '../../../utils/logger';
import {
  areUUIDsEqual,
  getDatabaseParent,
  getRelationPropertyValue,
  getStringPropertyValue,
  queryAllDatabasePages,
} from '../../../utils/notionUtils';

const MEMBER_PROPERTY = '団員';

/**
 * フォームに同じ団員が回答し直したとき、古い回答をゴミ箱へ移す。
 * 別人の回答や新しい回答を消さないよう、古い回答を1件に特定できたときだけ実行する。
 */
export async function handleDuplicateFormEntryRemoval(
  event: NotionAutomationWebhookEvent,
  services: Services
): Promise<void> {
  const { notion } = services;
  const page = event.data;

  // 遅れて届いた通知で、すでに消した回答を基準に別の回答を消さない。
  if (page.in_trash) {
    logger.info(`ページ ${page.id} はゴミ箱にあるため、重複した回答を確認しません`);
    return;
  }

  const [member] = await getRelationPropertyValue(notion.client, page, MEMBER_PROPERTY);
  if (!member) throw new Error('団員が見つかりません');

  const name = getStringPropertyValue(member, '名前')?.trim();
  if (!name) {
    // 空の氏名で検索すると、無題のページがすべて一致してしまう。
    logger.error(`団員 ${member.id} の氏名が空のため、重複した回答を確認しません`);
    return;
  }

  const parent = getDatabaseParent(page);
  if (!parent) throw new Error('親ページがデータベースではありません');

  const pages = await queryAllDatabasePages(
    notion.client,
    parent.databaseId,
    { property: '名前', title: { equals: name } },
    { dataSourceId: parent.dataSourceId }
  );
  const duplicates = pages.filter(
    (candidate) => isAnsweredBy(candidate, member.id) && isOlderThan(candidate, page)
  );

  if (duplicates.length === 0) return;
  if (duplicates.length > 1) {
    logger.error(
      `ページ ${page.id} より古い同じ団員の回答が ${duplicates.length} 件あるため、削除しませんでした。Notion で確認してください`
    );
    return;
  }

  const [duplicate] = duplicates;
  await notion.client.pages.update({ page_id: duplicate.id, in_trash: true });
  logger.info(`重複した古い回答 ${duplicate.id} をゴミ箱へ移しました（新しい回答: ${page.id}）`);
}

/** 氏名は同姓同名を区別できないため、団員のリレーションでも確かめる。 */
function isAnsweredBy(page: PageObjectResponse, memberId: string): boolean {
  const property = page.properties[MEMBER_PROPERTY];
  return (
    property?.type === 'relation' &&
    property.relation.some((relation) => areUUIDsEqual(relation.id, memberId))
  );
}

/** Notion の作成日時は分単位。同じ分に作られたページは前後を判断できないため、対象にしない。 */
function isOlderThan(candidate: PageObjectResponse, page: PageObjectResponse): boolean {
  return Date.parse(candidate.created_time) < Date.parse(page.created_time);
}
