import { Client } from '@notionhq/client';
import { PageObjectResponse } from '@notionhq/client/build/src/api-endpoints';
import { logger } from '../logger';
import { NotFoundPropertyError } from './errors';
import { resolveParentDataSourceId } from './parentUtils';
import { StatusPropertyType } from './types';

/** プロパティ名 -> 選択肢のID -> グループ名 */
type StatusGroups = Map<string, Map<string, StatusPropertyType>>;

/** データソースIDごとの、すべてのステータスの選択肢。 */
const statusGroupsByDataSource = new Map<string, StatusGroups>();

/** 利用者が設定を再読込したときに、覚えたステータスの選択肢を捨てる。 */
export function clearStatusPropertyCache(): void {
  statusGroupsByDataSource.clear();
}

/** 値が空なら undefined を返す。空が正常な項目では quiet を指定し、ログを出さない。 */
export function getStringPropertyValue(
  page: PageObjectResponse,
  key: string,
  { quiet = false }: { quiet?: boolean } = {}
): string | undefined {
  const property = page.properties[key];

  if (property) {
    if (property.type === 'title' && property.title.length > 0) {
      return property.title.map((item) => item.plain_text).join('');
    }
    if (property.type === 'rich_text' && property.rich_text.length > 0) {
      return property.rich_text.map((item) => item.plain_text).join('');
    }
    if (property.type === 'url') {
      return property.url ?? undefined;
    }
    if (property.type === 'number' && property.number !== null) {
      return property.number.toString();
    }
    if (property.type === 'select' && property.select) {
      return property.select.name;
    }
    if (property.type === 'multi_select' && property.multi_select) {
      return property.multi_select.map((option) => option.name).join(', ');
    }
    if (property.type === 'formula' && property.formula && property.formula.type === 'string') {
      return property.formula.string ?? undefined;
    }
    if (property.type === 'status' && property.status) {
      return property.status.name;
    }
  } else {
    throw new NotFoundPropertyError(`プロパティ ${key} が見つかりません`);
  }

  if (!quiet) {
    logger.info(`プロパティ ${key} は見つかりましたが、その値が存在しないか空になっています`, {
      debug: true,
    });
  }
  return undefined;
}

async function retrieveStatusGroups(client: Client, dataSourceId: string): Promise<StatusGroups> {
  const dataSource = await client.dataSources.retrieve({ data_source_id: dataSourceId });
  const statusGroups: StatusGroups = new Map();
  for (const [key, property] of Object.entries(dataSource.properties)) {
    if (property.type !== 'status') continue;
    const options = new Map<string, StatusPropertyType>();
    for (const group of property.status.groups) {
      for (const optionId of group.option_ids) {
        options.set(optionId, group.name as StatusPropertyType);
      }
    }
    statusGroups.set(key, options);
  }
  statusGroupsByDataSource.set(dataSourceId, statusGroups);
  return statusGroups;
}

export async function getStatusPropertyGroup(
  client: Client,
  page: PageObjectResponse,
  propertyKey: string
): Promise<StatusPropertyType> {
  const dataSourceId = await resolveParentDataSourceId(client, page);
  const property = page.properties[propertyKey];
  if (property?.type !== 'status' || !property.status) {
    throw new Error(`ステータスプロパティ ${propertyKey} が見つかりません`);
  }

  const statusId = property.status.id;
  // 覚えていない選択肢は、後から Notion で追加された可能性があるため、一度だけ取得し直す。
  const groupName =
    statusGroupsByDataSource.get(dataSourceId)?.get(propertyKey)?.get(statusId) ??
    (await retrieveStatusGroups(client, dataSourceId)).get(propertyKey)?.get(statusId);
  if (!groupName) {
    throw new Error(`ステータスプロパティ ${propertyKey} のグループが見つかりません`);
  }
  return groupName;
}

export function getPageTitle(page: PageObjectResponse): string {
  for (const [, prop] of Object.entries(page.properties)) {
    if (prop.type === 'title' && prop.title.length > 0) {
      return prop.title.map((title) => title.plain_text).join('');
    }
  }
  throw new Error('ページタイトルが見つかりません');
}

export async function getRelationPropertyValue(
  client: Client,
  page: PageObjectResponse,
  key: string
): Promise<PageObjectResponse[]> {
  const property = page.properties[key];
  if (property && property.type === 'relation' && property.relation) {
    const relations: PageObjectResponse[] = [];
    try {
      for (const relation of property.relation) {
        const response = (await client.pages.retrieve({
          page_id: relation.id,
        })) as PageObjectResponse;
        relations.push(response);
      }
    } catch (error) {
      throw new Error(`Cannot get relation property value for key: ${key}`, { cause: error });
    }
    return relations;
  }
  throw new Error(`Cannot get relation property value for key: ${key}`);
}
