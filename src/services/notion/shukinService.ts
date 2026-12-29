import { Client } from '@notionhq/client';
import { PageObjectResponse } from '@notionhq/client/build/src/api-endpoints';
import { config } from '../../config';
import { GlanzeMember, ShukinInfo, ShukinReply } from '../../types/types';
import { logger } from '../../utils/logger';
import {
  getStatusPropertyGroup,
  queryAllDatabasePages,
  StatusPropertyType,
} from '../../utils/notionUtils';

/** 集金の列なのに、その行のステータスが選ばれていない。Notion で入力するまで解消しない。 */
export class ShukinStatusMissingError extends Error {
  constructor(statusKey: string) {
    super(
      `集金DBの「${statusKey}」が未入力のため、集金状況を確認できません。集金の担当者に確認してください。`
    );
    this.name = 'ShukinStatusMissingError';
  }
}

export class ShukinService {
  private client: Client;
  private readonly reportedColumns = new Set<string>();

  private readonly ERROR_MESSAGES = {
    NO_DATA_FOUND:
      'Notion上の集金DBにあなたのデータが見つかりませんでした。マネジに連絡してください。',
  };

  private readonly STATUS_NOTES = [
    '内容に相違がある場合、パトマネさんに確認をしてください。',
    'もう一度確認したい場合は、何らかのメッセージをこの DM に送信してください。',
  ];

  private readonly PARTITION_LINE = '=============================';

  constructor(client: Client) {
    this.client = client;
  }

  public async retrieveShukinStatus(member: GlanzeMember): Promise<ShukinReply> {
    logger.info(
      `Starting retrieveShukinStatus for member: ${member.name} (Notion Page ID: ${member.notionPageId})`
    );
    try {
      const databaseId = config.getConfig('shukin_databaseid');
      logger.info(`Using databaseId for shukin: ${databaseId}`);

      logger.debug(`Executing queryAllDatabasePages for member: ${member.name}`);
      const response = await queryAllDatabasePages(this.client, databaseId, {
        property: '団員',
        relation: { contains: member.notionPageId },
      });
      logger.info(
        `queryAllDatabasePages result: found ${response.length} pages for member: ${member.name}`
      );

      if (response.length === 0) {
        throw new Error(this.ERROR_MESSAGES.NO_DATA_FOUND);
      } else if (response.length > 1) {
        // 複数のデータが見つかった場合はエラーログを出す
        // 処理は継続する
        logger.error(
          `retrieveShukinStatus: 団員 ${member.name} に対して、${response.length}件のデータが見つかりました。`
        );
      }

      const page = response[0] as PageObjectResponse;
      const shukinList = await this.extractShukinInfo(page);
      const replyMessage = this.formatShukinStatusMessage(member.name, shukinList);

      logger.info(`Successfully completed retrieveShukinStatus for member: ${member.name}`);
      return { status: 'success', message: replyMessage };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const errorDetails = error instanceof Error ? error.stack : errorMessage;
      logger.error(`Failed to retrieve shukin status for member ${member.name}: ${errorDetails}`);
      return { status: 'error', message: errorMessage };
    }
  }

  public async extractShukinInfo(page: PageObjectResponse): Promise<ShukinInfo[]> {
    logger.debug(`Starting extractShukinInfo for page ID: ${page.id}`);
    const shukinList: ShukinInfo[] = [];

    for (const [key, prop] of Object.entries(page.properties)) {
      if (prop.type !== 'number' || !prop.number) continue;

      const statusKey = `${key}ステータス`;
      const statusProp = page.properties[statusKey];
      if (statusProp?.type !== 'status') {
        this.reportSkippedColumn(key, statusKey);
        continue;
      }
      // 集金の列を黙って省くと、未払いがないかのように本人へ伝わってしまう。
      if (!statusProp.status) throw new ShukinStatusMissingError(statusKey);

      shukinList.push({
        shukinName: key,
        shukinAmount: `${prop.number.toLocaleString()}円`,
        shukinStatus: statusProp.status.name,
        shukinStatusPropertyType: await getStatusPropertyGroup(this.client, page, statusKey),
      });
    }

    logger.debug(
      `Successfully extracted ${shukinList.length} shukin items from page ID: ${page.id}`
    );
    return shukinList;
  }

  /**
   * 「期」や合計のように、集金ではない数値列もあるため、照会は続ける。
   * 列名の誤りで集金が表示されないことにも気づけるよう、列ごとに一度だけ知らせる。
   */
  private reportSkippedColumn(key: string, statusKey: string): void {
    if (this.reportedColumns.has(key)) return;
    this.reportedColumns.add(key);
    logger.error(
      `集金DBの数値列「${key}」は、対応するステータス「${statusKey}」がないため集金として扱いません。集金の列であれば、ステータスの列名と種類を確認してください`
    );
  }

  public formatShukinStatusMessage(memberName: string, shukinList: ShukinInfo[]): string {
    logger.debug(
      `Formatting shukin status message for member: ${memberName} with ${shukinList.length} items`
    );
    let message = `${this.PARTITION_LINE}\n## ${memberName} さんの集金状況\n`;

    const groups = [
      { name: '⚠️未払い', group: StatusPropertyType.TODO },
      { name: '🔄会計確認中', group: StatusPropertyType.IN_PROGRESS },
      { name: '✅支払済', group: StatusPropertyType.COMPLETE },
    ];

    for (const group of groups) {
      const filteredShukinList = shukinList.filter(
        (shukin) => shukin.shukinStatusPropertyType === group.group
      );

      message += `### ${group.name}\n`;
      if (filteredShukinList.length > 0) {
        filteredShukinList.forEach((shukin) => {
          message += `- ${shukin.shukinName}: ${shukin.shukinAmount}\n`;
        });
      } else {
        message += `この項目の集金はありません。\n`;
      }
    }

    message += '\n';

    this.STATUS_NOTES.forEach((note) => {
      message += `${note}\n`;
    });

    message += this.PARTITION_LINE;

    return message;
  }
}
