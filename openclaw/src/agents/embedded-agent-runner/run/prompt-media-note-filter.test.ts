import { describe, expect, it } from "vitest";

import {
  filterPromptImageFailureNotes,
  isPromptImageFailureNote,
  PROMPT_IMAGE_FAILURE_NOTE_SOURCE,
  PROMPT_IMAGE_FAILURE_NOTE_TYPE,
} from "./prompt-media-note-filter.js";

// Field failure this guards: an image attachment fails to hydrate once (blocked
// native tooling on a locked-down host), the runner persists a "could not be
// loaded" system note, and every later turn keeps reading it. Once the image
// hydrates again the stale note still claims the attachment is unavailable, so
// the model keeps telling the user to resend an image it can now see.
function promptImageFailureNote(runId = "run-1") {
  return {
    role: "custom",
    customType: PROMPT_IMAGE_FAILURE_NOTE_TYPE,
    content:
      "System note: 1 image attachment could not be loaded; their image contents are unavailable. Tell the user and ask them to resend the image; do not claim inspection.",
    display: true,
    details: { source: PROMPT_IMAGE_FAILURE_NOTE_SOURCE, runId, failedMediaCount: 1 },
    timestamp: 1,
  };
}

// Same custom-entry type, different source: model auto-revert notices share
// `openclaw.system-note` and must survive the filter.
function modelAutoRevertNote() {
  return {
    role: "custom",
    customType: PROMPT_IMAGE_FAILURE_NOTE_TYPE,
    content: "System note: model broken/bad failed; reverted to openai/good.",
    display: true,
    details: { source: "model-auto-revert" },
    timestamp: 2,
  };
}

describe("isPromptImageFailureNote", () => {
  it("matches the persisted prompt-image hydration notice", () => {
    expect(isPromptImageFailureNote(promptImageFailureNote())).toBe(true);
  });

  it("ignores system notes written by other sources", () => {
    expect(isPromptImageFailureNote(modelAutoRevertNote())).toBe(false);
  });

  it("ignores ordinary transcript messages", () => {
    expect(isPromptImageFailureNote({ role: "user", content: "hi" })).toBe(false);
    expect(isPromptImageFailureNote({ role: "assistant", content: "hello" })).toBe(false);
    expect(isPromptImageFailureNote({ role: "toolResult", content: "ok" })).toBe(false);
  });

  it("ignores a custom entry missing the source marker", () => {
    expect(
      isPromptImageFailureNote({
        role: "custom",
        customType: PROMPT_IMAGE_FAILURE_NOTE_TYPE,
        details: {},
      }),
    ).toBe(false);
  });
});

describe("filterPromptImageFailureNotes", () => {
  it("drops every persisted image-hydration notice from prompt history", () => {
    const messages = [
      { role: "user", content: "看看这张图" },
      promptImageFailureNote("run-1"),
      { role: "assistant", content: "图片无法加载" },
      promptImageFailureNote("run-2"),
      { role: "user", content: "再看看" },
    ];

    const filtered = filterPromptImageFailureNotes(messages);

    expect(filtered).toHaveLength(3);
    expect(filtered.some(isPromptImageFailureNote)).toBe(false);
    expect(filtered.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
  });

  it("keeps unrelated custom entries", () => {
    const note = modelAutoRevertNote();

    const filtered = filterPromptImageFailureNotes([note]);

    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.details.source).toBe("model-auto-revert");
  });

  it("returns the input array untouched when nothing matches", () => {
    const messages = [{ role: "user", content: "hi" }];

    expect(filterPromptImageFailureNotes(messages)).toBe(messages);
  });

  it("returns the input array for empty history", () => {
    const messages: Array<{ role: string }> = [];

    expect(filterPromptImageFailureNotes(messages)).toBe(messages);
  });
});
