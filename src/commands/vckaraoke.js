const { SlashCommandBuilder } = require('discord.js');
const guildSettings = require('../music/GuildSettings');
const musicManager = require('../music/MusicManager');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('vckaraoke')
    .setDescription('Stream live synced lyrics into the voice channel status as the song plays')
    .addBooleanOption(option =>
      option
        .setName('enabled')
        .setDescription('Turn live VC status lyrics on or off')
        .setRequired(false)
    ),

  aliases: ['vckaraoke', 'karaoke', 'vcl'],

  async execute(interaction) {
    const forced = interaction.options.getBoolean('enabled');
    const current = Boolean(guildSettings.get(interaction.guildId).vcKaraoke);
    const nextState = typeof forced === 'boolean' ? forced : !current;

    guildSettings.set(interaction.guildId, { vcKaraoke: nextState });

    const queue = musicManager.get(interaction.guildId);
    if (queue) {
      queue.setVcKaraoke(nextState);
    }

    return interaction.reply(
      `🎤 **Live VC Status Karaoke is now:** \`${nextState ? '🟢 ENABLED' : '⚪ DISABLED'}\`\n` +
      (nextState
        ? '✨ The voice channel status will update line-by-line with synced lyrics (zero chat spam).'
        : '🎵 The voice channel status will show the song title instead.')
    );
  },

  async executeMessage(message, args) {
    const input = args[0]?.toLowerCase();
    let forced;
    if (['on', 'enable', '1', 'true'].includes(input)) forced = true;
    else if (['off', 'disable', '0', 'false'].includes(input)) forced = false;

    const current = Boolean(guildSettings.get(message.guild.id).vcKaraoke);
    const nextState = typeof forced === 'boolean' ? forced : !current;

    guildSettings.set(message.guild.id, { vcKaraoke: nextState });

    const queue = musicManager.get(message.guild.id);
    if (queue) {
      queue.setVcKaraoke(nextState);
    }

    return message.reply(
      `🎤 **Live VC Status Karaoke is now:** \`${nextState ? '🟢 ENABLED' : '⚪ DISABLED'}\``
    );
  }
};
