import { APIResponseError, Client } from '@notionhq/client';
import {
  PageObjectResponse,
  QueryDataSourceParameters,
} from '@notionhq/client/build/src/api-endpoints';
import { normalizeUUID } from './uuidUtils';

/** Client ごとの databaseId -> dataSourceId。DBとデータソースの対応はほぼ変わらないため覚えておく。 */
let dataSourceIds = new WeakMap<Client, Map<string, string>>();

/** 利用者が設定を再読込したときに、覚えたデータソースIDをすべて捨てる。 */
export function clearDataSourceIdCache(): void {
  dataSourceIds = new WeakMap();
}

/** データベースの先頭のデータソースIDを返す。 */
export async function resolveDataSourceId(client: Client, databaseId: string): Promise<string> {
  const cacheKey = normalizeUUID(databaseId);
  const cached = dataSourceIds.get(client)?.get(cacheKey);
  if (cached) return cached;

  const database = await client.databases.retrieve({ database_id: databaseId });
  if (!('data_sources' in database) || database.data_sources.length === 0) {
    throw new Error(`データベース ${databaseId} にデータソースが見つかりません。`);
  }

  const dataSourceId = database.data_sources[0].id;
  const cache = dataSourceIds.get(client) ?? new Map<string, string>();
  cache.set(cacheKey, dataSourceId);
  dataSourceIds.set(client, cache);
  return dataSourceId;
}

export type DatabaseQueryOptions = Pick<
  QueryDataSourceParameters,
  'filter' | 'sorts' | 'page_size'
> & {
  /** 複数のデータソースを持つDBで、検索先を指定する場合に使う。省略時は先頭のデータソース。 */
  dataSourceId?: string;
};

/**
 * データベースのページを、Notion の応答1回分ずつ返す。
 * 途中で読むのをやめれば、残りは問い合わせない。
 */
export async function* iterateDatabasePages(
  client: Client,
  databaseId: string,
  { dataSourceId, ...query }: DatabaseQueryOptions = {}
): AsyncGenerator<PageObjectResponse[]> {
  try {
    const targetId = dataSourceId ?? (await resolveDataSourceId(client, databaseId));
    let cursor: string | undefined;
    do {
      const response = await client.dataSources.query({
        ...query,
        data_source_id: targetId,
        start_cursor: cursor,
        result_type: 'page',
      });
      yield response.results.filter(
        (result): result is PageObjectResponse => 'properties' in result
      );
      cursor = response.has_more ? (response.next_cursor ?? undefined) : undefined;
    } while (cursor);
  } catch (error) {
    if (error instanceof APIResponseError && error.status === 404) {
      // データソースが作り直された場合に、次の問い合わせで解決し直せるようにする。
      dataSourceIds.get(client)?.delete(normalizeUUID(databaseId));
      throw new Error(
        `Notionデータベースが見つかりません: ${databaseId}\nデータベースが存在しないか、Botに読み書きの権限がない可能性があります。データベースIDとIntegrationの共有設定を確認してください。`,
        { cause: error }
      );
    }
    throw error;
  }
}

export async function queryAllDatabasePages(
  client: Client,
  databaseId: string,
  filter?: QueryDataSourceParameters['filter'],
  options: Omit<DatabaseQueryOptions, 'filter'> = {}
): Promise<PageObjectResponse[]> {
  const pages: PageObjectResponse[] = [];
  for await (const batch of iterateDatabasePages(client, databaseId, { ...options, filter })) {
    pages.push(...batch);
  }
  return pages;
}
