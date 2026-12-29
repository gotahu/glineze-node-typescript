import {
  AutocompleteInteraction,
  ChatInputCommandInteraction,
  InteractionEditReplyOptions,
  MessageFlags,
  RESTPostAPIChatInputApplicationCommandsJSONBody,
} from 'discord.js';
import { Services } from '../../../types/types';

export type SlashCommandContext = {
  interaction: ChatInputCommandInteraction;
  services: Services;
  /** 保留にしてある応答へ返信する。複数回呼ぶと、前の内容を置き換える。 */
  reply(content: string | InteractionEditReplyOptions): Promise<unknown>;
};

/** ephemeral は、実行した本人だけに見える応答を表す。 */
export type SlashCommandVisibility = 'public' | 'ephemeral';

export type SlashCommand = {
  /** Discord に登録する名前・説明・引数。 */
  data: { name: string; toJSON(): RESTPostAPIChatInputApplicationCommandsJSONBody };
  /** admin は管理ロールを持つ人だけ、guild-member はサーバー内の全員が実行できる。 */
  access: 'admin' | 'guild-member';
  /** 実行を拒否したときの応答は、この指定によらず本人だけに見せる。 */
  visibility:
    SlashCommandVisibility | ((interaction: ChatInputCommandInteraction) => SlashCommandVisibility);
  /** 認可と応答の保留を済ませてから呼ばれる。必ず一度は reply する。 */
  execute(context: SlashCommandContext): Promise<void>;
  /** 引数の入力候補。実行と同じ認可を通った人にだけ返す。 */
  autocomplete?(interaction: AutocompleteInteraction): Promise<void>;
};

export const COMMAND_DONE = 'コマンドを実行しました。';

/** 1件のメッセージに収まらない内容を、分割して本人だけに返信する。 */
export async function replyInChunks(
  { interaction, reply }: SlashCommandContext,
  content: string
): Promise<void> {
  const [first, ...rest] = splitMessage(content);
  await reply(first);
  for (const chunk of rest) {
    await interaction.followUp({ content: chunk, flags: MessageFlags.Ephemeral });
  }
}

function splitMessage(content: string, maxLength = 1900): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const line of content.split('\n')) {
    if (line.length > maxLength) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      for (let offset = 0; offset < line.length; offset += maxLength) {
        chunks.push(line.slice(offset, offset + maxLength));
      }
      continue;
    }
    if (current && current.length + line.length + 1 > maxLength) {
      chunks.push(current);
      current = '';
    }
    current += `${current ? '\n' : ''}${line}`;
  }
  if (current) chunks.push(current);
  return chunks;
}
