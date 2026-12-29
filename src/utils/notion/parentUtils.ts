import { Client } from '@notionhq/client';
import { PageObjectResponse } from '@notionhq/client/build/src/api-endpoints';
import { resolveDataSourceId } from './queryUtils';

export type DatabaseParent = {
  databaseId: string;
  /** database_id の親には含まれない。必要なら resolveParentDataSourceId で求める。 */
  dataSourceId?: string;
};

/**
 * ページが属するデータベースを返す。データベースのページでなければ undefined。
 * Notion API の版によって親は database_id か data_source_id になるため、両方を同じ形にそろえる。
 */
export function getDatabaseParent(page: {
  parent: PageObjectResponse['parent'];
}): DatabaseParent | undefined {
  const { parent } = page;
  if (parent.type === 'database_id') return { databaseId: parent.database_id };
  if (parent.type === 'data_source_id' && parent.database_id) {
    return { databaseId: parent.database_id, dataSourceId: parent.data_source_id };
  }
  return undefined;
}

export async function resolveParentDataSourceId(
  client: Client,
  page: { parent: PageObjectResponse['parent'] }
): Promise<string> {
  const { parent } = page;
  if (parent.type === 'data_source_id') return parent.data_source_id;
  if (parent.type === 'database_id') return resolveDataSourceId(client, parent.database_id);
  throw new Error('ページの親がデータベースではありません');
}
