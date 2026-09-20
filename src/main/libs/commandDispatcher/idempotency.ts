const MAX_PROCESSED_COMMANDS = 1000;

const processedCommandIds = new Set<string>();

export const isProcessedCommand = (commandId: string): boolean => {
  if (processedCommandIds.has(commandId)) return true;
  processedCommandIds.add(commandId);
  if (processedCommandIds.size > MAX_PROCESSED_COMMANDS) {
    const first = processedCommandIds.values().next().value;
    if (first !== undefined) {
      processedCommandIds.delete(first);
    }
  }
  return false;
};

export const clearProcessedCommands = (): void => {
  processedCommandIds.clear();
};
