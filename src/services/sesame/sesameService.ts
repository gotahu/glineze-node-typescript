import axios from 'axios';
import { config } from '../../config';
import { env } from '../../env';
import {
  SesameAPIResponse,
  SesameDeviceStatus,
  SesameHistory,
  SesameLockStatus,
} from '../../types/types';
import { logger } from '../../utils/logger';

const REQUEST_TIMEOUT_MS = 10_000;

const REQUIRED_KEYS = [
  'sesame_app_api_url',
  'sesame_app_api_key',
  'sesame_device_uuid',
  'sesame_device_publickey',
] as const;

/** 表示メッセージが未設定のときに使う。「倉庫｜」は表示する側で付ける。 */
const DEFAULT_LOCK_STATUS_MESSAGES = {
  [SesameLockStatus.Locked]: '🔐施錠中',
  [SesameLockStatus.Unlocked]: '🈳解錠中',
  [SesameLockStatus.Error]: '🔄取得中',
};

type SesameConnection = { baseUrl: URL; apiKey: string; deviceUuid: string; publicKey: string };

export class SesameService {
  /** 接続に必要な設定がそろい、連携が有効なときだけ値を持つ。 */
  private connection?: SesameConnection;
  private lockStatusMessage: Record<SesameLockStatus, string> = DEFAULT_LOCK_STATUS_MESSAGES;

  constructor() {
    logger.info('SesameService の初期化を開始します。');

    try {
      this.reloadConfiguration();
    } catch (error) {
      // Sesame の設定不足で、ほかの機能まで起動できなくなることを防ぐ。
      logger.error('Sesame の設定に不備があるため、Sesame 連携を無効にして起動します', { error });
    }

    logger.info('SesameService の初期化が終了しました。');
  }

  /**
   * 設定を読み直す。有効にする設定なのに不備がある場合は、連携を止めたうえで例外を投げる。
   * 管理画面や /reload で、反映できなかったことを伝えられるようにするため。
   */
  public reloadConfiguration(): void {
    this.connection = undefined;

    const configuredEnabled = config.getOptional('sesame_enabled');
    const enabled = configuredEnabled ? configuredEnabled === 'true' : env.SESAME_ENABLED;
    if (!enabled) {
      logger.info('Sesame integration is disabled');
      return;
    }

    const missingKeys = REQUIRED_KEYS.filter((key) => !config.getOptional(key));
    if (missingKeys.length > 0) {
      throw new Error(`Sesame の設定が不足しています: ${missingKeys.join(', ')}`);
    }

    this.loadSesameLockStatusMessage();
    this.connection = {
      baseUrl: parseBaseUrl(config.getConfig('sesame_app_api_url')),
      apiKey: config.getConfig('sesame_app_api_key'),
      deviceUuid: config.getConfig('sesame_device_uuid'),
      publicKey: config.getConfig('sesame_device_publickey'),
    };
  }

  public isEnabled(): boolean {
    return this.connection !== undefined;
  }

  public getSesameLockStatusMessage(status: SesameLockStatus): string {
    return this.lockStatusMessage[status];
  }

  public loadSesameLockStatusMessage() {
    this.lockStatusMessage = {
      [SesameLockStatus.Locked]:
        config.getOptional('sesame_message_when_locked') ??
        DEFAULT_LOCK_STATUS_MESSAGES[SesameLockStatus.Locked],
      [SesameLockStatus.Unlocked]:
        config.getOptional('sesame_message_when_unlocked') ??
        DEFAULT_LOCK_STATUS_MESSAGES[SesameLockStatus.Unlocked],
      [SesameLockStatus.Error]:
        config.getOptional('sesame_message_when_loading') ??
        DEFAULT_LOCK_STATUS_MESSAGES[SesameLockStatus.Error],
    };
  }

  public async getSesameDeviceStatus(): Promise<SesameDeviceStatus> {
    const history = await this.retrieveKeyHistory();

    if (history.length === 0) {
      // 履歴がない場合
      return {
        lockStatus: SesameLockStatus.Error,
        latestType: 0,
        timestamp: new Date(0),
      };
    } else {
      // 履歴がある場合
      const latest = history[0];

      // デバイスの状態を返す
      return {
        lockStatus: this.getSesameLockStatus(latest.type),
        latestType: latest.type,
        timestamp: new Date(latest.timeStamp),
      };
    }
  }

  /**
   * type から SesameLockStatus を取得する
   * @param {number} type
   * @returns {SesameLockStatus}
   */
  public getSesameLockStatus(type: number): SesameLockStatus {
    const lockedTypes = [1, 6, 7, 10, 14, 16];
    const isLocked = lockedTypes.includes(type);
    const isUnavailable = type === -1;

    // TODO: unlocktypesを追加する

    return isUnavailable
      ? SesameLockStatus.Error
      : isLocked
        ? SesameLockStatus.Locked
        : SesameLockStatus.Unlocked;
  }

  public async retrieveKeyHistory(): Promise<SesameHistory[]> {
    const { connection } = this;
    if (!connection) throw new Error('Sesame integration is disabled');
    const url = new URL(`${encodeURIComponent(connection.deviceUuid)}/history`, connection.baseUrl);
    url.searchParams.append('a', connection.publicKey);
    url.searchParams.append('lg', '1');

    logger.info('Sesame の履歴を取得します。');

    try {
      const response = await axios.get(url.toString(), {
        headers: {
          'x-api-key': connection.apiKey,
        },
        // 応答がないまま、5分ごとの更新やコマンドが待ち続けないようにする。
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (response.status == 200) {
        logger.debug(`Sesame API response: ${JSON.stringify(response.data)}`);

        if (this.isSesameAPIResponse(response.data)) {
          return response.data.histories;
        } else {
          throw new Error('Invalid Sesame API response');
        }
      }
      return [];
    } catch (error) {
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      const reason = axios.isCancel(error)
        ? `${REQUEST_TIMEOUT_MS / 1_000}秒以内に応答がありませんでした`
        : error instanceof Error
          ? error.message
          : String(error);
      logger.error(`Sesame API Error: ${status ?? '応答なし'} - ${reason}`, { error });

      return [];
    }
  }

  private isSesameAPIResponse(data: unknown): data is SesameAPIResponse {
    if (typeof data !== 'object' || data === null) return false;
    const candidate = data as Record<string, unknown>;
    return Array.isArray(candidate.histories) && typeof candidate.cursor === 'number';
  }
}

/** 末尾の / がないと、相対パスの結合で最後の階層が失われるため補う。 */
function parseBaseUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch (error) {
    throw new Error('Sesame API の URL が不正です', { cause: error });
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}
