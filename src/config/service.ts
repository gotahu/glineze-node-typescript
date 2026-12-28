import { logger } from '../utils/logger';
import {
  CONFIG_DEFINITIONS,
  ConfigEffect,
  ConfigKey,
  isConfigKey,
  normalizeConfigValue,
} from './definitions';
import { ConfigRepository } from './repository';
import { ConfigStore } from './store';

const EFFECT_LABELS: Record<ConfigEffect, string> = {
  'bot-profile': 'Botのプロフィール',
  'practice-template': '練習連絡テンプレート',
  sesame: 'Sesame',
  reminder: 'リマインダー',
};

export type ConfigEffectHandlers = Partial<Record<ConfigEffect, () => unknown | Promise<unknown>>>;

export class ConfigService {
  private effectHandlers: ConfigEffectHandlers = {};
  private lastReloadAt?: Date;
  private lastReloadError?: string;

  constructor(
    public readonly repository: ConfigRepository,
    public readonly store: ConfigStore
  ) {}

  public setEffectHandlers(handlers: ConfigEffectHandlers): void {
    this.effectHandlers = handlers;
  }

  public getReloadStatus(): { at?: Date; error?: string } {
    return { at: this.lastReloadAt, error: this.lastReloadError };
  }

  public async initialize(): Promise<void> {
    logger.info('Config の初期化を開始します。');
    try {
      await this.loadIntoStore();
      logger.info(`Config を Notion から ${this.store.getAll().size} 件読み込みました。`);
    } catch (error) {
      logger.error('Config の初期化に失敗しました。');
      throw new Error('Failed to initialize configuration', { cause: error });
    }
  }

  /**
   * Notion の最新値を取り込み、変更された設定に対応する実行時処理を反映します。
   * 複数プロセスで同じ設定データベースを共有する場合の同期に使用します。
   */
  public async refresh(): Promise<string[]> {
    const changedKeys = await this.loadIntoStore();
    if (changedKeys.size === 0) return [];

    const effects = new Set<ConfigEffect>();
    for (const key of changedKeys) {
      if (!isConfigKey(key)) continue;
      const definition = CONFIG_DEFINITIONS[key];
      const effect = 'effect' in definition ? definition.effect : undefined;
      if (effect) effects.add(effect);
    }

    logger.info(`Config の変更を Notion から同期しました: ${[...changedKeys].join(', ')}`);
    await this.runEffects(effects);
    return [...changedKeys];
  }

  /**
   * 利用者の操作による再読込。値の差分にかかわらず、登録済みの処理をすべて実行します。
   * テンプレート本文のように、設定値が同じでも読み直す必要があるものを含むためです。
   */
  public async reload(): Promise<void> {
    await this.loadIntoStore();
    logger.info('Config を Notion から再読込しました。');
    await this.runEffects(
      new Set(Object.keys(this.effectHandlers) as ConfigEffect[]),
      '設定は再読込しましたが、次の項目に反映できませんでした'
    );
  }

  /** Notion の値でストアを置き換え、変わったキーを返します。 */
  private async loadIntoStore(): Promise<Set<string>> {
    let values: ReadonlyMap<string, string>;
    try {
      ({ values } = await this.repository.load());
    } catch (error) {
      this.lastReloadAt = new Date();
      this.lastReloadError = 'Notion から設定を再読込できませんでした。';
      throw error;
    }

    const previous = this.store.getAll();
    const changedKeys = new Set<string>();
    for (const key of new Set([...previous.keys(), ...values.keys()])) {
      if (previous.get(key) !== values.get(key)) changedKeys.add(key);
    }

    this.store.replace(values);
    this.lastReloadAt = new Date();
    this.lastReloadError = undefined;
    return changedKeys;
  }

  public get(key: string): string {
    return this.store.get(key);
  }

  public getAll(): ReadonlyMap<string, string> {
    return this.store.getAll();
  }

  public async update(key: string, value: string): Promise<void> {
    await this.updateMany({ [key]: value });
  }

  public async updateMany(input: Readonly<Record<string, string>>): Promise<void> {
    const normalized = new Map<string, string>();
    for (const [key, value] of Object.entries(input)) {
      normalized.set(key, normalizeConfigValue(key, value));
    }

    const effects = new Set<ConfigEffect>();
    let updatedCount = 0;
    try {
      for (const [key, value] of normalized) {
        if (
          (key === 'sesame_enabled' || key === 'reminder_databaseid') &&
          !this.repository.pages.has(key)
        ) {
          await this.repository.create(key, value);
        } else {
          await this.repository.update(key, value);
        }
        updatedCount++;
        if (isConfigKey(key)) {
          const definition = CONFIG_DEFINITIONS[key];
          const effect = 'effect' in definition ? definition.effect : undefined;
          if (effect) effects.add(effect);
        }
      }
    } catch (error) {
      if (updatedCount === 0) throw error;
      logger.error('Config の更新に失敗したため、Notion から再読込します。', { error });
      try {
        // 保存できた項目の処理も実行されるよう、差分を反映する refresh を使う。
        await this.refresh();
      } catch (refreshError) {
        // 反映の失敗は runEffects が記録する。読込の失敗は、元のエラーを隠さずに伝える。
        if (!(refreshError instanceof ConfigEffectError)) {
          logger.error('Config の再読込にも失敗しました。', { error: refreshError });
          throw new ConfigPartialUpdateError(
            [...normalized.keys()],
            { cause: error },
            '設定の一部が更新された可能性があります。Notion からの再読込にも失敗しました。'
          );
        }
      }
      throw new ConfigPartialUpdateError([...normalized.keys()], { cause: error });
    }

    for (const [key, value] of normalized) this.store.values.set(key, value);
    logger.info(`Config を更新しました: ${[...normalized.keys()].join(', ')}`);
    await this.runEffects(effects);
  }

  private async runEffects(
    effects: ReadonlySet<ConfigEffect>,
    failureMessage?: string
  ): Promise<void> {
    const scheduledEffects = [...effects];
    const effectResults = await Promise.allSettled(
      scheduledEffects.map(async (effect) => {
        await this.effectHandlers[effect]?.();
        return effect;
      })
    );
    const failedEffects: ConfigEffect[] = [];
    effectResults.forEach((result, index) => {
      if (result.status !== 'rejected') return;
      const effect = scheduledEffects[index];
      failedEffects.push(effect);
      logger.error(`設定の変更を${EFFECT_LABELS[effect]}に反映できませんでした。`, {
        error: result.reason,
      });
    });
    if (failedEffects.length > 0) throw new ConfigEffectError(failedEffects, failureMessage);
  }

  public getDefinitions(
    category?: string
  ): Array<[ConfigKey, (typeof CONFIG_DEFINITIONS)[ConfigKey]]> {
    return (
      Object.entries(CONFIG_DEFINITIONS) as Array<
        [ConfigKey, (typeof CONFIG_DEFINITIONS)[ConfigKey]]
      >
    ).filter(([, definition]) => !category || definition.category === category);
  }
}

export class ConfigPartialUpdateError extends Error {
  constructor(
    public readonly attemptedKeys: string[],
    options?: ErrorOptions,
    message = '設定の一部が更新された可能性があります。Notion から再読込しました。'
  ) {
    super(message, options);
    this.name = 'ConfigPartialUpdateError';
  }
}

export class ConfigEffectError extends Error {
  constructor(
    public readonly failedEffects: ConfigEffect[],
    message = '設定は保存しましたが、次の項目に反映できませんでした'
  ) {
    super(`${message}: ${failedEffects.map((effect) => EFFECT_LABELS[effect]).join('、')}`);
    this.name = 'ConfigEffectError';
  }
}
