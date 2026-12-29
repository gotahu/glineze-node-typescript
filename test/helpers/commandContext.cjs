/** コマンド定義の execute に渡す context。options には、引数の名前と値を渡す。 */
function createCommandContext({
  subcommand = null,
  options = {},
  services = {},
  ...interaction
} = {}) {
  const replies = [];
  const read = (name) => options[name] ?? null;
  return {
    replies,
    services,
    interaction: {
      user: { id: 'caller' },
      ...interaction,
      options: {
        getSubcommand: () => subcommand,
        getString: read,
        getInteger: read,
        getBoolean: read,
        getChannel: read,
      },
    },
    reply: async (content) => replies.push(content),
  };
}

module.exports = { createCommandContext };
