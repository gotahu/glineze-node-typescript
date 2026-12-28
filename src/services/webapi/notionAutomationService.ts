import { config } from '../../config';
import { NotionAutomationWebhookEvent, Services } from '../../types/types';
import { logger } from '../../utils/logger';
import { env, parseCommaSeparatedIds } from '../../env';
import { normalizeUUID } from '../../utils/notionUtils';
import { handleDuplicateFormEntryRemoval } from '../notion/automation/FormAutomation';
import { processShukinStatusChange } from '../notion/automation/ShukinAutomation';
import { NotionWebhookSecurity } from './notionWebhookSecurity';

export class UnsupportedNotionWebhookResourceError extends Error {}

type AutomationHandler = (event: NotionAutomationWebhookEvent, services: Services) => Promise<void>;

/**
 * データベースごとの処理の対応表。ここにないデータベースのイベントでは何もしない。
 * 重複の削除はページを消す処理なので、明示的に登録したデータベースだけを対象にする。
 */
function createAutomationHandlers(): Map<string, AutomationHandler> {
  const handlers = new Map<string, AutomationHandler>();
  for (const id of parseCommaSeparatedIds(env.NOTION_AUTOMATION_FORM_DATABASE_IDS ?? '')) {
    handlers.set(normalizeUUID(id), handleDuplicateFormEntryRemoval);
  }

  // 後から登録し、フォームとして誤って指定されていても集金DBのページは消さない。
  const shukinDatabaseId = config.getOptional('shukin_databaseid');
  if (shukinDatabaseId) handlers.set(normalizeUUID(shukinDatabaseId), processShukinStatusChange);
  return handlers;
}

export class NotionAutomationService {
  constructor(
    private readonly services: Services,
    private readonly webhookSecurity: NotionWebhookSecurity
  ) {}

  public async handleNotionAutomationWebhookEvent(event: NotionAutomationWebhookEvent) {
    logger.info('Notion Automation: Webhook event received');

    const page = await this.services.notion.client.pages.retrieve({ page_id: event.data.id });
    if (!('parent' in page) || page.parent.type !== 'database_id') {
      throw new UnsupportedNotionWebhookResourceError(
        'Notion automation event did not resolve to a database page'
      );
    }
    if (!this.webhookSecurity.isAllowedDatabase(page.parent.database_id)) {
      throw new UnsupportedNotionWebhookResourceError(
        'Notion automation event resolved outside the configured database allowlist'
      );
    }

    const authoritativeDatabaseId = page.parent.database_id;
    const authoritativeEvent: NotionAutomationWebhookEvent = { ...event, data: page };

    logger.info('Notion Automation: Database event received');

    const handler = createAutomationHandlers().get(normalizeUUID(authoritativeDatabaseId));
    if (!handler) {
      logger.info(
        `Notion Automation: データベース ${authoritativeDatabaseId} に対応する処理がないため、何もしません`
      );
      return;
    }
    await handler(authoritativeEvent, this.services);
  }
}
