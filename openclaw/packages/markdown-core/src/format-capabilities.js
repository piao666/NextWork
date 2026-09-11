const NATIVE_FORMAT_CONSTRUCTS = {
    bold: "native",
    italic: "native",
    underline: "native",
    strikethrough: "native",
    spoiler: "native",
    codeInline: "native",
    codeBlock: "native",
    codeLanguage: "native",
    linkLabel: "native",
    heading: "native",
    bulletList: "native",
    orderedList: "native",
    taskList: "native",
    table: "native",
    blockquote: "native",
    image: "native",
    mention: "native",
};
/** Defines a channel profile with native support as the default for each construct. */
function defineFormatProfile(profile) {
    return {
        ...profile,
        constructs: { ...NATIVE_FORMAT_CONSTRUCTS, ...profile.constructs },
    };
}
/** Runtime helpers for defining static channel formatting capabilities. */
export const FormatCapabilityProfile = { define: defineFormatProfile };
