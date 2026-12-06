const { SlashCommandBuilder } = require('discord.js');
const guildSettings = require('../music/GuildSettings');
const musicManager = require('../music/MusicManager');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('crossfade')
    .setDescription('Enable or disable smooth auto-crossfade between songs')
    .addBooleanOption(option =>
      option
        .setName('enabled')
        .setDescription('Turn auto-crossfade on or off')
        .setRequired(false)
    )
    .addIntegerOption(option =>
      option
        .setName('seconds')
        .setDescription('Crossfade overlap duration in seconds (2–12, or 0 to disable)')
        .setMinValue(0)
        .setMaxValue(12)
        .setRequired(false)
    ),

  aliases: ['crossfade', 'cf', 'fade'],

  async execute(interaction) {
    const enabledOpt = interaction.options.getBoolean('enabled');
    const secondsOpt = interaction.options.getInteger('seconds');
    const current = guildSettings.get(interaction.guildId).crossfadeSeconds || 0;

    let nextSeconds;
    if (typeof secondsOpt === 'number') {
      nextSeconds = secondsOpt === 1 ? 2 : secondsOpt; // 0 disables, min active fade is 2s
    } else if (typeof enabledOpt === 'boolean') {
      nextSeconds = enabledOpt ? (current > 0 ? current : 5) : 0;
    } else {
      nextSeconds = current > 0 ? 0 : 5;
    }

    guildSettings.set(interaction.guildId, { crossfadeSeconds: nextSeconds });

    const queue = musicManager.get(interaction.guildId);
    if (queue) {
      queue.setCrossfade(nextSeconds);
    }

    if (nextSeconds > 0) {
      return interaction.reply(
        `🎚️ **Auto-Crossfade is now:** \`🟢 ENABLED (${nextSeconds}s)\`\n` +
        '✨ Songs will smoothly blend into the next track with zero silence gap.'
      );
    }

    return interaction.reply(
      '🎚️ **Auto-Crossfade is now:** `⚪ DISABLED`\n' +
      '⏹️ Songs will play cleanly from start to finish without overlapping.'
    );
  },

  async executeMessage(message, args) {
    const input = args[0]?.toLowerCase();
    const current = guildSettings.get(message.guild.id).crossfadeSeconds || 0;

    let nextSeconds;
    if (!input) {
      nextSeconds = current > 0 ? 0 : 5;
    } else if (['off', 'disable', '0', 'false'].includes(input)) {
      nextSeconds = 0;
    } else if (['on', 'enable', 'true'].includes(input)) {
      nextSeconds = current > 0 ? current : 5;
    } else {
      const parsed = parseInt(input, 10);
      if (isNaN(parsed) || parsed < 0 || parsed > 12) {
        return message.reply('❌ Use `!crossfade on`, `!crossfade off`, or `!crossfade <2-12>`.');
      }
      nextSeconds = parsed === 1 ? 2 : parsed;
    }

    guildSettings.set(message.guild.id, { crossfadeSeconds: nextSeconds });

    const queue = musicManager.get(message.guild.id);
    if (queue) {
      queue.setCrossfade(nextSeconds);
    }

    if (nextSeconds > 0) {
      return message.reply(`🎚️ **Auto-Crossfade is now:** \`🟢 ENABLED (${nextSeconds}s)\``);
    }
    return message.reply('🎚️ **Auto-Crossfade is now:** `⚪ DISABLED`');
  }
};
