import { logger } from './utils/logger';

export type ShutdownStep = { name: string; stop(): void | Promise<void> };

/** Docker は停止の合図から10秒で強制終了する。3段階のどれかが待ち続けても、その前に終える。 */
const STEP_TIMEOUT_MS = 3_000;

/**
 * 並べた順に1つずつ停止する。失敗や時間切れがあっても、残りの停止は続ける。
 * @returns すべて正常に停止できたか
 */
export async function runShutdown(
  steps: readonly ShutdownStep[],
  timeoutMs = STEP_TIMEOUT_MS
): Promise<boolean> {
  let succeeded = true;
  for (const { name, stop } of steps) {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${timeoutMs}ms 以内に停止しませんでした`)),
        timeoutMs
      );
    });
    try {
      await Promise.race([(async () => stop())(), timeout]);
      logger.info(`${name}を停止しました。`);
    } catch (error) {
      succeeded = false;
      logger.error(`${name}の停止に失敗しました: ${error}`, { error });
    } finally {
      clearTimeout(timer);
    }
  }
  return succeeded;
}

/**
 * SIGINT と SIGTERM を受けたら、getSteps が返す順に停止してプロセスを終える。
 * 停止中にもう一度 Ctrl+C を押したときなど、同じ合図の2回目では直ちに終了する。
 */
export function registerShutdownSignals(getSteps: () => readonly ShutdownStep[]): void {
  let stopping = false;
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, async () => {
      if (stopping) return;
      stopping = true;
      logger.info(`${signal} を受け取ったため、停止処理を始めます。`);
      process.exit((await runShutdown(getSteps())) ? 0 : 1);
    });
  }
}
