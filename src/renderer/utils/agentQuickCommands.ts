interface QuickCommandLike {
  prompt?: string;
  isDefault?: unknown;
  is_default?: unknown;
}

export const isDefaultQuickCommand = (command: QuickCommandLike): boolean => {
  const value = command.isDefault ?? command.is_default;
  return value === true || value === 1 || value === '1' || value === 'true';
};

export const resolveDefaultQuickCommandPrompt = (
  commands?: QuickCommandLike[] | null,
): string | undefined => {
  const validCommands = commands?.filter(command => command.prompt?.trim()) ?? [];
  const defaultCommand = validCommands.find(isDefaultQuickCommand) ?? validCommands[0];
  return defaultCommand?.prompt?.trim();
};
