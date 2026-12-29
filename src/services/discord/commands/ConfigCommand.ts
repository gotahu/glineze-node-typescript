import { AutocompleteInteraction, SlashCommandBuilder } from 'discord.js';
import { config, isSensitiveConfigKey } from '../../../config';
import { replyInChunks, SlashCommand, SlashCommandContext } from './slashCommand';

export const configCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('config')
    .setDescription('Bot の設定を確認・変更します（運営・事務・技術ロール専用）')
    .addSubcommand((command) =>
      command.setName('list').setDescription('設定キーと現在値の一覧を表示します')
    )
    .addSubcommand((command) =>
      command
        .setName('get')
        .setDescription('指定した設定の現在値を表示します')
        .addStringOption((option) =>
          option
            .setName('key')
            .setDescription('確認する設定キー')
            .setRequired(true)
            .setAutocomplete(true)
        )
    )
    .addSubcommand((command) =>
      command
        .setName('set')
        .setDescription('設定値を変更し、Notion に保存します')
        .addStringOption((option) =>
          option
            .setName('key')
            .setDescription('変更する設定キー')
            .setRequired(true)
            .setAutocomplete(true)
        )
        .addStringOption((option) =>
          option
            .setName('value')
            .setDescription('新しい設定値')
            .setRequired(true)
            .setMaxLength(2000)
        )
    ),
  access: 'admin',
  visibility: 'ephemeral',
  execute: executeConfig,
  autocomplete: suggestConfigKeys,
};

async function executeConfig(context: SlashCommandContext): Promise<void> {
  const { interaction, reply } = context;
  const subcommand = interaction.options.getSubcommand();
  if (subcommand === 'list') {
    const lines = [...config.getAllConfigs()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, value]) => {
        const displayed = displayValue(key, value);
        const preview = displayed.length > 200 ? `${displayed.slice(0, 197)}...` : displayed;
        return `• \`${key}\`: ${preview}`;
      });
    await replyInChunks(context, lines.join('\n') || '設定はありません。');
    return;
  }

  const key = interaction.options.getString('key', true);
  if (subcommand === 'get') {
    const value = config.getAllConfigs().get(key);
    if (value === undefined) {
      await reply(`設定キー \`${key}\` は存在しません。`);
      return;
    }
    await replyInChunks(context, `\`${key}\`: ${displayValue(key, value)}`);
    return;
  }

  const value = interaction.options.getString('value', true);
  await config.setConfig(key, value);
  await reply(`設定 \`${key}\` を更新しました。`);
}

async function suggestConfigKeys(interaction: AutocompleteInteraction): Promise<void> {
  const focused = interaction.options.getFocused().toLowerCase();
  const choices = [...config.getAllConfigs().keys()]
    .filter((key) => key.toLowerCase().includes(focused))
    .slice(0, 25)
    .map((key) => ({ name: key, value: key }));
  await interaction.respond(choices);
}

function displayValue(key: string, value: string): string {
  return isSensitiveConfigKey(key) ? '••••••••' : value;
}
