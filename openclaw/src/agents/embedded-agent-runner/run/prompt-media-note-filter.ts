/**
 * Transcript filter for prompt-image hydration failure notices.
 *
 * When a prompt image fails to hydrate, the runner tells the model inside the
 * current turn's projected content (see `images.ts`), and additionally persists
 * the same sentence as a `custom` system note so the session UI can show why an
 * attachment was unusable.
 *
 * Only the projected turn text belongs to the model. The persisted note must
 * never reach a later model request: it stays in the transcript forever, so once
 * the image hydrates again the stale note keeps asserting the attachment is
 * unavailable and the model keeps answering "image could not be loaded" even on
 * turns where the image was delivered. Dropping it here keeps the record visible
 * in the session without corrupting model history.
 */
import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";

/** Custom-entry type shared by every OpenClaw system note; `details.source` narrows it. */
export const PROMPT_IMAGE_FAILURE_NOTE_TYPE = "openclaw.system-note";
/** Source marker used only by the prompt-image hydration failure note. */
export const PROMPT_IMAGE_FAILURE_NOTE_SOURCE = "prompt-image-hydration";

type PromptMediaNoteLike = {
  role: string;
  customType?: unknown;
  details?: unknown;
};

/** Returns whether a transcript message is the persisted prompt-image failure notice. */
export function isPromptImageFailureNote(message: PromptMediaNoteLike): boolean {
  if (message.role !== "custom" || message.customType !== PROMPT_IMAGE_FAILURE_NOTE_TYPE) {
    return false;
  }
  // `openclaw.system-note` is shared with unrelated notices (e.g. model auto-revert),
  // so the source marker is what identifies this one.
  return asOptionalRecord(message.details)?.source === PROMPT_IMAGE_FAILURE_NOTE_SOURCE;
}

/** Removes persisted prompt-image failure notices from prompt history, keeping the input array when nothing matched. */
export function filterPromptImageFailureNotes<T extends PromptMediaNoteLike>(messages: T[]): T[] {
  if (messages.length === 0) {
    return messages;
  }
  const kept = messages.filter((message) => !isPromptImageFailureNote(message));
  return kept.length === messages.length ? messages : kept;
}
