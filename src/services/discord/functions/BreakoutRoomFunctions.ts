import {
  ChannelType,
  Collection,
  Guild,
  GuildMember,
  Message,
  VoiceBasedChannel,
} from 'discord.js';
import { logger } from '../../../utils/logger';

async function createBreakoutRooms(guild: Guild, number: number) {
  // サーバーにブレイクアウトルームを引数で指定された数だけ作成する
  for (let i = 0; i < number; i++) {
    const roomName = `BR-${i + 1}`;
    await guild.channels
      .create({
        name: roomName,
        type: ChannelType.GuildVoice,
      })
      .then(() => {
        logger.info(`ブレイクアウトルーム ${roomName} を作成しました`);
      })
      .catch((error) => {
        logger.error(`ブレイクアウトルーム ${roomName} の作成に失敗しました: ${error}`);
      });
  }
}

/** サーバーからブレイクアウトルームを全て削除し、削除できなかった件数を返す。 */
async function removeBreakoutRooms(guild: Guild): Promise<number> {
  const rooms = [...guild.channels.cache.values()].filter((channel) =>
    channel.name.startsWith('BR-')
  );
  const results = await Promise.all(
    rooms.map(async (room) => {
      try {
        await room.delete();
        logger.info(`ブレイクアウトルーム ${room.name} を削除しました`);
        return true;
      } catch (error) {
        logger.error(`ブレイクアウトルーム ${room.name} の削除に失敗しました`, { error });
        return false;
      }
    })
  );
  return results.filter((removed) => !removed).length;
}

/**
 * コマンド実行ユーザーが所属するボイスチャンネルをランダムにブレイクアウトルームに分割する
 * @param channel
 */
async function randomBreakoutRooms(message: Message) {
  const guild = message.guild;
  const member = message.member as GuildMember;

  if (!guild || !member) {
    await message.reply('サーバーまたはユーザーが見つかりません。管理者に連絡してください。');
    logger.error('Guild or member is not found');
    return;
  }

  // ブレイクアウトルームを取得
  const breakoutRooms = guild.channels.cache.filter(
    (channel) => channel.name.startsWith('BR-') && channel.isVoiceBased()
  ) as Collection<string, VoiceBasedChannel>;

  if (breakoutRooms.size === 0) {
    await message.reply('ブレイクアウトルームが未作成です');
    logger.error('Breakout rooms are not found');
    return;
  }

  // ユーザーが所属するボイスチャンネルを取得
  const voiceChannel = await getUserVoiceChannel(guild, member);

  if (!voiceChannel) {
    await message.reply('ボイスチャンネルに参加してから実行してください');
    logger.error('User is not in a voice channel');
    return;
  }

  // ユーザーが所属するボイスチャンネルに所属するメンバーを取得
  const members = voiceChannel.members;

  // ブレイクアウトルームにメンバーをランダムに分割
  // メンバーをシャッフル
  const shuffledMembers = members.random(members.size);

  // ブレイクアウトルームを配列に変換して操作しやすくする
  const breakoutRoomArray = Array.from(breakoutRooms.values());

  // メンバーをブレイクアウトルームにランダムに割り振る
  const results = await Promise.all(
    shuffledMembers.map(async (member, index) => {
      const roomIndex = index % breakoutRoomArray.length; // ブレイクアウトルームの数で割って割り振る
      try {
        // メンバーを対応するブレイクアウトルームに移動
        await member.voice.setChannel(breakoutRoomArray[roomIndex]);
        return true;
      } catch (error) {
        logger.error(`Failed to move member: ${member.displayName}`, { error });
        return false;
      }
    })
  );
  const failedCount = results.filter((moved) => !moved).length;

  await message.reply(
    failedCount === 0
      ? 'メンバーをランダムにブレイクアウトルームに分配しました'
      : `メンバー ${results.length} 人のうち ${failedCount} 人を、ブレイクアウトルームへ移動できませんでした`
  );
  logger.info(
    `Breakout room distribution finished: ${results.length} members, ${failedCount} failed`
  );
}

async function getUserVoiceChannel(
  guild: Guild,
  member: GuildMember
): Promise<VoiceBasedChannel | null> {
  const voiceState = guild.voiceStates.cache.get(member.id);

  if (voiceState?.channel) {
    return voiceState.channel;
  } else {
    return null;
  }
}

export { createBreakoutRooms, removeBreakoutRooms, randomBreakoutRooms };
