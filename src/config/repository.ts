import { Client } from '@notionhq/client';
import { PageObjectResponse } from '@notionhq/client/build/src/api-endpoints';
import { getStringPropertyValue, queryAllDatabasePages } from '../utils/notionUtils';

export type ConfigurationPage = {
  pageId: string;
  valuePropertyType: 'rich_text' | 'title' | 'url' | 'number' | 'select' | 'multi_select';
};

const VALUE_PROPERTY_TYPES: readonly string[] = [
  'rich_text',
  'title',
  'url',
  'number',
  'select',
  'multi_select',
] satisfies ConfigurationPage['valuePropertyType'][];

export type ConfigSnapshot = {
  values: Map<string, string>;
  pages: Map<string, ConfigurationPage>;
};

export class ConfigRepository {
  /** 書き込めるページ。値が空のページも含める。含めないと、同じキーのページを重複して作ってしまう。 */
  public readonly pages = new Map<string, ConfigurationPage>();
  private client?: Client;

  constructor(
    private readonly token: string,
    private readonly databaseId: string,
    private readonly createClient: (token: string) => Client = (auth) => new Client({ auth })
  ) {}

  private getClient(): Client {
    return (this.client ??= this.createClient(this.token));
  }

  public async load(): Promise<ConfigSnapshot> {
    const notionPages = await queryAllDatabasePages(this.getClient(), this.databaseId);
    const values = new Map<string, string>();
    const pages = new Map<string, ConfigurationPage>();

    for (const page of notionPages) {
      // 毎分読み込むため、空の行があってもログには出さない。
      const key = getStringPropertyValue(page, 'key', { quiet: true });
      if (!key) continue;
      const value = getStringPropertyValue(page, 'value', { quiet: true });
      // 同じキーが複数あるときは、値のあるページを空のページより優先する。
      if (!value && (pages.has(key) || values.has(key))) continue;

      if (value) values.set(key, value);
      const configurationPage = toConfigurationPage(page);
      if (configurationPage) pages.set(key, configurationPage);
      else pages.delete(key);
    }

    this.pages.clear();
    for (const [key, page] of pages) this.pages.set(key, page);
    return { values, pages };
  }

  public async update(key: string, value: string): Promise<void> {
    const page = this.pages.get(key);
    if (!page) throw new Error(`Config に key: ${key} が存在しないか、更新できない形式です。`);

    await this.getClient().pages.update({
      page_id: page.pageId,
      properties: { value: createNotionValueProperty(page.valuePropertyType, value) },
    });
  }

  /**
   * 設定のページを新しく作る。前回の読込より後に追加された場合や、書き込めない形式の場合に
   * 重複して作らないよう、作る前に同じキーのページを Notion で探す。
   */
  public async create(key: string, value: string): Promise<void> {
    const client = this.getClient();
    const [existing] = await queryAllDatabasePages(client, this.databaseId, {
      property: 'key',
      title: { equals: key },
    });
    if (existing) {
      const configurationPage = toConfigurationPage(existing);
      if (configurationPage) this.pages.set(key, configurationPage);
      return this.update(key, value);
    }

    // value の種類はデータベースで共通なので、読み込み済みのページに合わせる。
    const [knownPage] = this.pages.values();
    const valuePropertyType = knownPage?.valuePropertyType ?? 'rich_text';
    const page = await client.pages.create({
      parent: { database_id: this.databaseId },
      properties: {
        key: { title: [{ type: 'text', text: { content: key } }] },
        value: createNotionValueProperty(valuePropertyType, value),
      },
    });
    this.pages.set(key, { pageId: page.id, valuePropertyType });
  }
}

function toConfigurationPage(page: PageObjectResponse): ConfigurationPage | undefined {
  const type = page.properties.value?.type;
  if (!type || !VALUE_PROPERTY_TYPES.includes(type)) return undefined;
  return {
    pageId: page.id,
    valuePropertyType: type as ConfigurationPage['valuePropertyType'],
  };
}

export function createNotionValueProperty(
  type: ConfigurationPage['valuePropertyType'],
  value: string
) {
  const text = [{ type: 'text' as const, text: { content: value } }];
  switch (type) {
    case 'rich_text':
      return { rich_text: text };
    case 'title':
      return { title: text };
    case 'url':
      return { url: value };
    case 'number': {
      const number = Number(value);
      if (!Number.isFinite(number)) throw new Error('数値として解釈できない値です。');
      return { number };
    }
    case 'select':
      return { select: { name: value } };
    case 'multi_select':
      return {
        multi_select: value
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
          .map((name) => ({ name })),
      };
  }
}
