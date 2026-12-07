const { SlashCommandBuilder } = require('discord.js');
const musicManager = require('../music/MusicManager');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('sleep')
    .setDescription('Set a sleep timer that gently fades out the music and stops playback')
    .addIntegerOption(option =>
      option
        .setName('minutes')
        .setDescription('Minutes until fade-out (1–240, or 0 to cancel)')
        .setMinValue(0)
        .setMaxValue(240)
        .setRequired(true)
    ),

  aliases: ['sleep', 'sleeptimer', 'timer'],

  async execute(interaction) {
    const queue = musicManager.get(interaction.guildId);
    if (!queue) {
      return interaction.reply({ content: '❌ Ash is not active in any voice channel!', ephemeral: true });
    }

    const minutes = interaction.options.getInteger('minutes');
    if (minutes <= 0) {
      const cancelled = queue.cancelSleepTimer();
      return interaction.reply(
        cancelled
          ? '⏰ **Sleep timer cancelled.** Music will keep playing normally.'
          : '⏰ No sleep timer was active.'
      );
    }

    queue.setSleepTimer(minutes);
    return interaction.reply(
      `🌙 **Sleep timer set for \`${minutes} minute(s)\`.**\n` +
      '🔉 Ash will gently fade the volume down to 0% before stopping.'
    );
  },

  async executeMessage(message, args) {
    const queue = musicManager.get(message.guild.id);
    if (!queue) {
      return message.reply('❌ Ash is not active in any voice channel!');
    }

    const minutes = parseInt(args[0], 10);
    if (isNaN(minutes) || minutes < 0 || minutes > 240) {
      return message.reply('❌ Provide minutes between `1` and `240` (or `0` to cancel). Example: `!sleep 30`');
    }

    if (minutes === 0) {
      const cancelled = queue.cancelSleepTimer();
      return message.reply(cancelled ? '⏰ **Sleep timer cancelled.**' : '⏰ No sleep timer was active.');
    }

    queue.setSleepTimer(minutes);
    return message.reply(`🌙 **Sleep timer set for \`${minutes} minute(s)\`** with gentle fade-out.`);
  }
};
