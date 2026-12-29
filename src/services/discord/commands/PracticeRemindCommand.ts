import { SlashCommandBuilder } from 'discord.js';
import { PracticeReminderResult, remindPracticesToChannel } from '../../notion/practiceFunctions';
import { SlashCommand } from './slashCommand';

export const practiceRemindCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('practice-remind')
    .setDescription('このチャンネルへ場所取りのリマインドを送信します'),
  access: 'admin',
  visibility: 'public',
  async execute({ interaction, services, reply }) {
    if (!interaction.channelId) throw new Error('送信先チャンネルを取得できませんでした。');
    await reply(
      describePracticeReminderResult(
        await remindPracticesToChannel(services, interaction.channelId)
      )
    );
  },
};

function describePracticeReminderResult(result: PracticeReminderResult): string {
  const { practiceCount, sentCount, failedCount, invalidFacilityCount } = result;
  const lines: string[] = [];
  if (practiceCount === 0) {
    lines.push('場所取りリマインドの対象になる練習はないため、送信しませんでした。');
  } else if (failedCount === 0) {
    lines.push(`場所取りのリマインドを ${sentCount} 件送信しました。`);
  } else if (sentCount === 0) {
    lines.push(`場所取りのリマインド ${practiceCount} 件の送信に、すべて失敗しました。`);
  } else {
    lines.push(
      `場所取りのリマインド ${practiceCount} 件のうち ${sentCount} 件を送信し、${failedCount} 件は失敗しました。` +
        '再実行すると、送信済みの分も重複して届きます。'
    );
  }
  if (invalidFacilityCount > 0) {
    lines.push(
      `施設名またはリマインド日数を読み取れない施設が ${invalidFacilityCount} 件あり、確認できませんでした。`
    );
  }
  return lines.join('\n');
}
