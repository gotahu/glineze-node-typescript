import { EventEmitter } from 'events';
import { env } from '../env';
import { LoggerConfig, LogLevel, LogMessage } from '../types/types';
import { formatLogMetadata, redactSecrets } from './logMetadata';

const KNOWN_SECRETS = [
  env.DISCORD_BOT_TOKEN,
  env.DISCORD_RELAY_WEBHOOK,
  env.NOTION_TOKEN,
  env.NOTION_AUTOMATION_VERIFICATION_TOKEN,
  env.ADMIN_AUTH_SECRET,
];

export class Logger extends EventEmitter {
  private static instance: Logger;
  private readonly config: LoggerConfig;

  private constructor(config: LoggerConfig) {
    super();
    this.config = config;
  }

  public static getInstance(): Logger {
    if (!Logger.instance) {
      Logger.instance = new Logger({
        loggerChannelId: env.DISCORD_LOG_CHANNEL_ID || '',
        lineNotifyToken: env.LINE_NOTIFY_VOID_TOKEN || '',
        enableDebugOutput: env.NODE_ENV !== 'production',
      });
    }
    return Logger.instance;
  }

  public getLoggerChannelId(): string {
    return this.config.loggerChannelId;
  }

  private formatLogMessage(
    level: LogLevel,
    message: string,
    metadata?: Record<string, unknown>
  ): LogMessage {
    return {
      level,
      message: redactSecrets(message, KNOWN_SECRETS),
      timestamp: new Date(),
      metadata,
    };
  }

  /** 例外の詳細は標準出力だけに出す。Discord には message だけを送る。 */
  private formatConsoleLine({ timestamp, message, metadata }: LogMessage): string {
    const details = redactSecrets(formatLogMetadata(metadata), KNOWN_SECRETS);
    return `[${timestamp.toISOString()}] ${message}${details}`;
  }

  private emitDiscordLog(logMessage: LogMessage): void {
    if (!this.config.loggerChannelId) return;
    // Instead of using DiscordService directly, emit an event so app.ts can handle it
    this.emit('discordLog', logMessage);
  }

  public async info(message: string, metadata?: Record<string, unknown>): Promise<void> {
    const logMessage = this.formatLogMessage(LogLevel.INFO, message, metadata);
    console.log(this.formatConsoleLine(logMessage));

    if (metadata?.debug) {
      this.emitDiscordLog(logMessage);
    }
  }

  public async debug(message: string, metadata?: Record<string, unknown>): Promise<void> {
    if (!this.config.enableDebugOutput) return;

    const logMessage = this.formatLogMessage(LogLevel.DEBUG, message, metadata);
    console.log(this.formatConsoleLine(logMessage));
    this.emitDiscordLog(logMessage);
  }

  public async error(message: string, metadata?: Record<string, unknown>): Promise<void> {
    const logMessage = this.formatLogMessage(LogLevel.ERROR, message, metadata);
    console.error(this.formatConsoleLine(logMessage));

    this.emitDiscordLog(logMessage);
  }
}

export const logger = Logger.getInstance();
