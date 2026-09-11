import { lazyCompile } from "./protocol-validator.js";
import { ApprovalGetResultSchema, ApprovalHistoryResultSchema, ApprovalResolveResultSchema, } from "./schema/approvals.js";
export const validateApprovalGetResult = lazyCompile(ApprovalGetResultSchema);
export const validateApprovalHistoryResult = lazyCompile(ApprovalHistoryResultSchema);
export const validateApprovalResolveResult = lazyCompile(ApprovalResolveResultSchema);
