import { sha256Hex } from "../../infra/crypto-digest.js";
export function hashSkillProposalContent(content) {
    return sha256Hex(content);
}
