import { AutocompleteInteraction, ChatInputCommandInteraction, MessageFlags } from 'discord.js';
import { Services } from '../../types/types';
import { logger } from '../../utils/logger';
import { hasAdminRole, isAdminRoleName } from './authorization';
import { breakoutRoomCommand } from './commands/BreakoutRoomCommand';
import { configCommand } from './commands/ConfigCommand';
import { countdownCommand } from './commands/CountdownCommand';
import { deleteChannelCommand } from './commands/DeleteChannelCommand';
import { practiceNotifyCommand } from './commands/PracticeNotifyCommand';
import { practiceRemindCommand } from './commands/PracticeRemindCommand';
import { practiceTemplateCommand } from './commands/PracticeTemplateCommand';
import { reloadCommand } from './commands/ReloadCommand';
import { remindCommand } from './commands/RemindCommand';
import { remindersCommand } from './commands/RemindersCommand';
import { sesameCommand } from './commands/SesameCommand';
import { SlashCommand, SlashCommandVisibility } from './commands/slashCommand';
import { updateBotProfileCommand } from './commands/UpdateBotProfileCommand';
import { versionCommand } from './commands/VersionCommand';

const SLASH_COMMANDS: readonly SlashCommand[] = [
  remindCommand,
  configCommand,
  countdownCommand,
  remindersCommand,
  breakoutRoomCommand,
  deleteChannelCommand,
  reloadCommand,
  sesameCommand,
  versionCommand,
  updateBotProfileCommand,
  practiceTemplateCommand,
  practiceNotifyCommand,
  practiceRemindCommand,
];

const COMMANDS_BY_NAME = new Map(SLASH_COMMANDS.map((command) => [command.data.name, command]));

export const slashCommandData = SLASH_COMMANDS.map((command) => command.data.toJSON());

function hasAuthorizedSlashCommandRole(
  interaction: ChatInputCommandInteraction | AutocompleteInteraction
): boolean {
  if (!interaction.inGuild() || !interaction.guild || !interaction.member) return false;

  const memberRoles = interaction.member.roles;
  if (Array.isArray(memberRoles)) {
    return memberRoles.some((roleId) =>
      isAdminRoleName(interaction.guild!.roles.cache.get(roleId)?.name)
    );
  }

  return hasAdminRole({ roles: memberRoles });
}

function isAuthorized(
  command: SlashCommand | undefined,
  interaction: ChatInputCommandInteraction | AutocompleteInteraction
): boolean {
  if (command?.access === 'guild-member') return interaction.inGuild();
  return hasAuthorizedSlashCommandRole(interaction);
}

function getVisibility(
  { visibility }: SlashCommand,
  interaction: ChatInputCommandInteraction
): SlashCommandVisibility {
  return typeof visibility === 'function' ? visibility(interaction) : visibility;
}

export async function handleSlashCommand(
  interaction: ChatInputCommandInteraction,
  services: Services
): Promise<void> {
  const command = COMMANDS_BY_NAME.get(interaction.commandName);
  const authorized = isAuthorized(command, interaction);
  const ephemeral = !authorized || !command || getVisibility(command, interaction) === 'ephemeral';
  await interaction.deferReply(ephemeral ? { flags: MessageFlags.Ephemeral } : {});

  try {
    if (!authorized) {
      await interaction.editReply(
        'このコマンドを実行するには「運営」「事務」「技術」のいずれかのロールが必要です。'
      );
      return;
    }
    if (!command) {
      await interaction.editReply('未対応のコマンドです。');
      return;
    }
    await command.execute({
      interaction,
      services,
      reply: (content) => interaction.editReply(content),
    });
  } catch (error) {
    logger.error(`スラッシュコマンド ${interaction.commandName} の実行に失敗しました: ${error}`, {
      error,
    });
    await interaction.editReply('コマンド実行時にエラーが発生しました。管理者に連絡してください。');
  }
}

export async function handleAutocomplete(interaction: AutocompleteInteraction): Promise<void> {
  const command = COMMANDS_BY_NAME.get(interaction.commandName);
  if (!command?.autocomplete) return;
  if (!isAuthorized(command, interaction)) {
    await interaction.respond([]);
    return;
  }
  await command.autocomplete(interaction);
}
