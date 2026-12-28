import {
  CONFIG_DEFINITIONS,
  ConfigCategory,
  ConfigEffectError,
  ConfigKey,
  ConfigService,
  isConfigKey,
  normalizeConfigValue,
} from '../../config';
import type { Client } from '@notionhq/client';
import { env } from '../../env';
import {
  AVAILABLE_PLACEHOLDERS,
  PRACTICE_TEMPLATE_PAGE_ID_CONFIG_KEY,
  PracticeTemplatePageChangedError,
  PracticeTemplateReloadResult,
} from '../notion/practiceTemplateService';
import { areUUIDsEqual } from '../../utils/notionUtils';
import { AdminLoginLinkService } from './adminLoginLinkService';

const PRACTICE_TEMPLATE_BODY_LABEL = '練習連絡の本文';
const NOTHING_SUBMITTED = '変更する設定を入力してください。';

export type AdminSettingField = {
  key: ConfigKey;
  label: string;
  description: string;
  input: 'text' | 'textarea' | 'date' | 'url' | 'secret' | 'boolean';
  secret: boolean;
  configured: boolean;
  discordChannel: boolean;
  notionDatabase: boolean;
  value?: string;
};

type PracticeTemplateAdminService = {
  getStatus(): PracticeTemplateReloadResult;
  getTemplatePreview(): string;
  /** 保存できない本文なら例外を投げる。 */
  validateTemplate(template: string): void;
  reload(): Promise<PracticeTemplateReloadResult>;
  updateTemplate(
    template: string,
    options: { expectedPageId: string }
  ): Promise<PracticeTemplateReloadResult>;
};

/** 画面から届いた練習連絡の本文。 */
export type PracticeTemplateSubmission = {
  body: string;
  /** 本文の表示元のページ。組み込みの本文を表示していたときは空になる。 */
  pageId?: string;
};

export type AdminConsoleRuntime = {
  notion: {
    client?: Pick<Client, 'databases'>;
    practiceTemplateService: PracticeTemplateAdminService;
  };
  discord?: {
    client: {
      isReady(): boolean;
      channels: {
        fetch(id: string): Promise<{
          name?: string | null;
          guild?: { name: string };
          isSendable(): boolean;
          isThread?(): boolean;
        } | null>;
      };
    };
  };
  sesame?: { isEnabled?(): boolean };
};

export type DiscordChannelVerification = {
  id: string;
  name: string;
  serverName: string;
  kind: 'チャンネル' | 'スレッド';
};

export type NotionDatabaseVerification = {
  id: string;
  name: string;
};

export class AdminConsoleService {
  constructor(
    private readonly configs: ConfigService,
    private readonly runtime: AdminConsoleRuntime,
    private readonly loginLinks?: AdminLoginLinkService
  ) {}

  public getConfigReloadStatus(): { at?: Date; error?: string } {
    return this.configs.getReloadStatus();
  }

  public getSettings(category: ConfigCategory): AdminSettingField[] {
    return this.configs.getDefinitions(category).map(([key, definition]) => {
      const currentValue =
        key === 'sesame_enabled'
          ? (this.configs.getAll().get(key) ??
            String(this.runtime.sesame?.isEnabled?.() ?? env.SESAME_ENABLED))
          : (this.configs.getAll().get(key) ?? '');
      const secret = 'secret' in definition && Boolean(definition.secret);
      return {
        key,
        label: definition.label,
        description: definition.description,
        input: definition.input,
        secret,
        configured: currentValue.length > 0,
        discordChannel: isDiscordChannelKey(key),
        notionDatabase: isNotionDatabaseKey(key),
        ...(secret ? {} : { value: currentValue }),
      };
    });
  }

  public async updateSettings(
    category: ConfigCategory,
    input: Readonly<Record<string, string>>
  ): Promise<string[]> {
    for (const key of Object.keys(input)) {
      if (!isConfigKey(key) || CONFIG_DEFINITIONS[key].category !== category) {
        throw new AdminOperationError(`この画面から設定 ${key} は変更できません。`);
      }
    }
    const submitted = this.collectSubmitted(input);
    if (submitted.size === 0) throw new AdminOperationError(NOTHING_SUBMITTED);
    return this.configs.updateMany(this.withoutUnchanged(submitted));
  }

  /**
   * 設定と練習連絡の本文をまとめて保存する。
   * 本文の不備で設定だけが保存されることのないよう、書き込む前に両方を確かめる。
   * @returns 書き込んだ項目。設定はキー、本文は「練習連絡の本文」で表す
   */
  public async updateAllSettings(
    input: Readonly<Record<string, string>>,
    practiceTemplate?: PracticeTemplateSubmission
  ): Promise<string[]> {
    const submitted = this.collectSubmitted(input);
    if (submitted.size === 0 && practiceTemplate === undefined) {
      throw new AdminOperationError(NOTHING_SUBMITTED);
    }

    const updates = this.withoutUnchanged(submitted);
    const template = practiceTemplate && toLineFeeds(practiceTemplate.body);
    if (template === undefined || !this.isPracticeTemplateChanged(template)) {
      return this.configs.updateMany(updates);
    }
    const expectedPageId = this.assertPracticeTemplateSavable(
      template,
      practiceTemplate?.pageId,
      updates[PRACTICE_TEMPLATE_PAGE_ID_CONFIG_KEY]
    );

    // 反映だけに失敗したときは設定を保存できているので、本文の保存は続ける。
    let effectError: ConfigEffectError | undefined;
    let updatedKeys: string[] = [];
    try {
      updatedKeys = await this.configs.updateMany(updates);
    } catch (error) {
      if (!(error instanceof ConfigEffectError)) throw error;
      effectError = error;
    }
    try {
      await this.runtime.notion.practiceTemplateService.updateTemplate(template, {
        expectedPageId,
      });
    } catch (error) {
      throw new AdminTemplateSaveError(
        [
          effectError?.message ?? (updatedKeys.length > 0 ? 'ほかの設定は保存しました。' : ''),
          '練習連絡の本文は保存できませんでした。',
          error instanceof PracticeTemplatePageChangedError
            ? error.message
            : 'テンプレートページの構成と共有設定を確認してください。',
        ]
          .filter(Boolean)
          .join(' '),
        { cause: error }
      );
    }
    if (effectError) throw effectError;
    return [...updatedKeys, PRACTICE_TEMPLATE_BODY_LABEL];
  }

  /** 入力のうち、保存の対象になるものを取り出す。空欄の秘密値と、未設定のまま空の項目は除く。 */
  private collectSubmitted(input: Readonly<Record<string, string>>): Map<ConfigKey, string> {
    const submitted = new Map<ConfigKey, string>();
    for (const [key, value] of Object.entries(input)) {
      if (!isConfigKey(key)) throw new AdminOperationError(`設定 ${key} は変更できません。`);
      const definition = CONFIG_DEFINITIONS[key];
      const secret = 'secret' in definition && Boolean(definition.secret);
      if (value.trim() === '' && (secret || !this.configs.getOptional(key))) continue;
      submitted.set(key, toLineFeeds(value));
    }
    return submitted;
  }

  /** 現在の値と同じものを除く。以前に保存された、今の検証に通らない値も、変えなければ妨げない。 */
  private withoutUnchanged(submitted: ReadonlyMap<ConfigKey, string>): Record<string, string> {
    return Object.fromEntries(
      [...submitted].filter(([key, value]) => {
        const current = this.configs.getOptional(key);
        return current === undefined || toLineFeeds(current) !== value;
      })
    );
  }

  private isPracticeTemplateChanged(template: string): boolean {
    const current = this.runtime.notion.practiceTemplateService.getTemplatePreview();
    return template !== toLineFeeds(current);
  }

  /**
   * 本文を保存してよいか、何も書き込まないうちに確かめる。
   * @returns 本文を書き込むページ
   */
  private assertPracticeTemplateSavable(
    template: string,
    displayedPageId?: string,
    submittedPageId?: string
  ): string {
    try {
      this.runtime.notion.practiceTemplateService.validateTemplate(template);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new AdminOperationError(`練習連絡の本文を保存できません: ${reason}`);
    }

    const currentPageId = this.configs.getOptional(PRACTICE_TEMPLATE_PAGE_ID_CONFIG_KEY);
    if (submittedPageId && !(currentPageId && areUUIDsEqual(submittedPageId, currentPageId))) {
      // 画面の本文は変更前のページのもの。続けて書くと、新しいページの本文を失う。
      throw new AdminOperationError(
        'テンプレートページの変更と本文の編集は同時に保存できません。先にページだけを変更し、新しいページの本文を確認してから編集してください。'
      );
    }
    if (!currentPageId) {
      throw new AdminOperationError(
        '練習連絡の本文を保存するには、先に「練習連絡テンプレートページ」を設定してください。'
      );
    }
    // 読込に失敗していると、画面には組み込みや以前のページの本文が出ている。
    const { pageId: loadedPageId } = this.runtime.notion.practiceTemplateService.getStatus();
    if (!loadedPageId || !areUUIDsEqual(loadedPageId, currentPageId)) {
      throw new AdminOperationError(
        '設定中のテンプレートページから本文を読み込めていないため、上書きを防ぐために保存を中止しました。テンプレートを再読込してから編集してください。'
      );
    }
    // 別のタブでページを変えて読込まで済んでいても、この画面の本文は変更前のページのもの。
    if (!displayedPageId || !areUUIDsEqual(displayedPageId, currentPageId)) {
      throw new AdminOperationError(new PracticeTemplatePageChangedError().message);
    }
    return displayedPageId;
  }

  public getPracticeTemplate() {
    const service = this.runtime.notion.practiceTemplateService;
    return {
      status: service.getStatus(),
      preview: service.getTemplatePreview(),
      placeholders: [...AVAILABLE_PLACEHOLDERS],
    };
  }

  public async reloadPracticeTemplate(): Promise<PracticeTemplateReloadResult> {
    const result = await this.runtime.notion.practiceTemplateService.reload();
    if (!result.updated) throw new AdminOperationError(result.message);
    return result;
  }

  public async verifyDiscordChannel(
    key: ConfigKey,
    input: string
  ): Promise<DiscordChannelVerification> {
    if (!isDiscordChannelKey(key)) {
      throw new AdminOperationError('この設定は Discord チャンネル ID ではありません。');
    }

    const id = normalizeConfigValue(key, input);
    const client = this.runtime.discord?.client;
    if (!client?.isReady()) {
      throw new AdminOperationError('Discord Bot が接続されていないため確認できません。');
    }

    try {
      const channel = await client.channels.fetch(id);
      if (!channel) throw new AdminOperationError('指定したチャンネルが見つかりません。');
      if (!channel.isSendable()) {
        throw new AdminOperationError('Bot がメッセージを送信できないチャンネルです。');
      }
      const kind = channel.isThread?.() ? 'スレッド' : 'チャンネル';
      return {
        id,
        name: channel.name || '名称不明',
        serverName: channel.guild?.name || 'サーバー名不明',
        kind,
      };
    } catch (error) {
      if (error instanceof AdminOperationError) throw error;
      throw new AdminOperationError(
        'チャンネルを確認できませんでした。IDとBotの閲覧権限を確認してください。'
      );
    }
  }

  public async verifyNotionDatabase(
    key: ConfigKey,
    input: string
  ): Promise<NotionDatabaseVerification> {
    if (!isNotionDatabaseKey(key)) {
      throw new AdminOperationError('この設定は Notion データベース ID ではありません。');
    }

    const id = normalizeConfigValue(key, input);
    const client = this.runtime.notion.client;
    if (!client) throw new AdminOperationError('Notion に接続されていないため確認できません。');

    try {
      const database = await client.databases.retrieve({ database_id: id });
      const name =
        ('title' in database ? database.title.map((item) => item.plain_text).join('') : '') ||
        ('data_sources' in database ? database.data_sources[0]?.name : '') ||
        '名称不明';
      return { id, name };
    } catch {
      throw new AdminOperationError(
        'Notion データベースを確認できませんでした。IDとBotの閲覧権限を確認してください。'
      );
    }
  }

  public async reloadConfig(): Promise<void> {
    await this.configs.reload();
  }

  public async rotateLoginLink(): Promise<void> {
    if (!this.loginLinks) throw new AdminOperationError('管理画面ログインリンクは無効です。');
    await this.loginLinks.rotate();
  }

  public getSystemStatus() {
    return {
      nodeEnv: env.NODE_ENV,
      notionAutomationEnabled: env.NOTION_AUTOMATION_ENABLED,
      sesameEnabled: this.runtime.sesame?.isEnabled?.() ?? env.SESAME_ENABLED,
      adminEnabled: env.ADMIN_ENABLED || env.NODE_ENV === 'development',
      discordTokenConfigured: Boolean(env.DISCORD_BOT_TOKEN),
      notionTokenConfigured: Boolean(env.NOTION_TOKEN),
      branch: env.BRANCH,
    };
  }
}

function isDiscordChannelKey(key: ConfigKey): boolean {
  return /(?:channelid|threadid)$/.test(key);
}

function isNotionDatabaseKey(key: ConfigKey): boolean {
  return /_databaseid$/.test(key);
}

/** フォームの送信方法によって改行コードが変わるため、比較と保存の前にそろえる。 */
function toLineFeeds(value: string): string {
  return value.replaceAll('\r\n', '\n');
}

/** 設定の保存後に、練習連絡の本文だけを保存できなかった。 */
export class AdminTemplateSaveError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'AdminTemplateSaveError';
  }
}

export class AdminOperationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AdminOperationError';
  }
}
