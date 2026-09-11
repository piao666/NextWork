import { readFile } from "node:fs/promises";
function decodeXml(value) {
    return value
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, "&");
}
function readSkillField(block, field) {
    const match = new RegExp(`^[ ]{4}<${field}>(.*)</${field}>$`, "mu").exec(block)?.[1];
    return match === undefined ? undefined : decodeXml(match);
}
/** Select Code Mode skills from the exact catalog rendered into this run's prompt. */
export function resolveCodeModeSkills(params) {
    const catalog = /<available_skills>\n([\s\S]*?)\n<\/available_skills>/u.exec(params.skillsPrompt)?.[1];
    if (!catalog) {
        return [];
    }
    const candidatesByName = new Map(params.candidates.map((skill) => [skill.name, skill]));
    const result = [];
    for (const match of catalog.matchAll(/^[ ]{2}<skill>\n([\s\S]*?)\n[ ]{2}<\/skill>$/gmu)) {
        const block = match[1] ?? "";
        const name = readSkillField(block, "name");
        const location = readSkillField(block, "location");
        const source = name ? candidatesByName.get(name) : undefined;
        if (!name || !location || !source) {
            continue;
        }
        result.push({
            name,
            description: source.description,
            location,
            source: { filePath: source.filePath, readContent: source.readContent },
            reader: params.reader,
        });
    }
    return result;
}
export async function readCodeModeSkill(skill, signal) {
    if (typeof skill.source.readContent === "string") {
        return skill.source.readContent;
    }
    if (skill.reader) {
        return await skill.reader({ location: skill.location, signal });
    }
    return await readFile(skill.source.filePath, { encoding: "utf8", signal });
}
