import { execCommand, noteOutsideEdit } from '@ein/ui/signals';

/** Run a command for a page, noting that the pages behind it are to read again; answers its error, or nothing. */
export const run = async (command: string): Promise<string | undefined> => {
  try {
    await execCommand(command);
    noteOutsideEdit();
    return undefined;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
};
