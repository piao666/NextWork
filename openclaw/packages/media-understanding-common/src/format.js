const sectionByKind = {
    "audio.transcription": { title: "Audio", label: "Transcript" },
    "image.description": { title: "Image", label: "Description" },
    "video.description": { title: "Video", label: "Description" },
};
function formatSection(title, label, text, userText) {
    const lines = [`[${title}]`];
    if (userText) {
        lines.push(`User text:\n${userText}`);
    }
    lines.push(`${label}:\n${text}`);
    return lines.join("\n");
}
/** Formats media-understanding outputs into the chat body sent back to the model. */
export function formatMediaUnderstandingBody(params) {
    const outputs = params.outputs.filter((output) => output.text.trim());
    if (outputs.length === 0) {
        return params.body ?? "";
    }
    const userText = params.body?.trim() || undefined;
    const sections = [];
    if (userText && outputs.length > 1) {
        sections.push(`User text:\n${userText}`);
    }
    const counts = new Map();
    for (const output of outputs) {
        counts.set(output.kind, (counts.get(output.kind) ?? 0) + 1);
    }
    const seen = new Map();
    for (const output of outputs) {
        const count = counts.get(output.kind) ?? 1;
        const next = (seen.get(output.kind) ?? 0) + 1;
        seen.set(output.kind, next);
        const suffix = count > 1 ? ` ${next}/${count}` : "";
        const section = sectionByKind[output.kind];
        sections.push(formatSection(`${section.title}${suffix}`, section.label, output.text, outputs.length === 1 ? userText : undefined));
    }
    return sections.join("\n\n").trim();
}
/** Formats one or more audio transcript outputs for legacy transcript-only callers. */
export function formatAudioTranscripts(outputs) {
    if (outputs.length === 1) {
        const [output] = outputs;
        if (output) {
            return output.text;
        }
        throw new Error("expected single audio transcript to be defined");
    }
    return outputs.map((output, index) => `Audio ${index + 1}:\n${output.text}`).join("\n\n");
}
