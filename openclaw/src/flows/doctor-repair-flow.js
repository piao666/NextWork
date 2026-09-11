// Doctor repair flow builds and runs repair actions for doctor findings.
import { uniqueStrings } from "@openclaw/normalization-core/string-normalization";
import { scrubDoctorErrorMessage } from "./doctor-error-message.js";
import { defineSplitHealthCheckInput, normalizeHealthCheck } from "./health-check-adapter.js";
import { listHealthChecks } from "./health-check-registry.js";
/** Runs health checks in fix mode, applies repair outputs, and validates repaired scopes. */
export async function runDoctorHealthRepairs(ctx, opts = {}) {
    const inputs = opts.checks ?? listHealthChecks().map(defineSplitHealthCheckInput);
    const checks = inputs.map(normalizeHealthCheck);
    const findings = [];
    const remainingFindings = [];
    const changes = [];
    const warnings = [];
    const diffs = [];
    const effects = [];
    let cfg = ctx.cfg;
    let checksRepaired = 0;
    let checksValidated = 0;
    for (const check of checks) {
        const detectCtx = { ...ctx, cfg };
        const runResult = await runHealthCheck(check, detectCtx, opts);
        cfg = runResult.config;
        findings.push(...runResult.findings);
        // Only a completed validation can replace this check's original findings;
        // skipped, failed, and unvalidated siblings must remain visible in mixed batches.
        remainingFindings.push(...(runResult.checksValidated > 0 ? runResult.remainingFindings : runResult.findings));
        changes.push(...runResult.changes);
        warnings.push(...runResult.warnings);
        diffs.push(...runResult.diffs);
        effects.push(...runResult.effects);
        checksRepaired += runResult.checksRepaired;
        checksValidated += runResult.checksValidated;
    }
    return {
        config: cfg,
        findings,
        remainingFindings,
        changes,
        warnings,
        diffs,
        effects,
        checksRun: checks.length,
        checksRepaired,
        checksValidated,
    };
}
async function runHealthCheck(check, ctx, opts) {
    if (check.sourceContract === "split") {
        return runSplitHealthCheck(check, ctx, opts);
    }
    return runRunnableHealthCheck(check, ctx, opts);
}
async function runSplitHealthCheck(check, ctx, opts) {
    const findings = [];
    const remainingFindings = [];
    const changes = [];
    const warnings = [];
    const diffs = [];
    const effects = [];
    let cfg = ctx.cfg;
    let checksRepaired = 0;
    let checksValidated = 0;
    let checkFindings;
    try {
        checkFindings = await check.detect(ctx);
    }
    catch (err) {
        warnings.push(`${check.id} detect failed: ${scrubDoctorErrorMessage(err)}`);
        return repairRunResult(cfg, findings, remainingFindings, changes, warnings, diffs, effects);
    }
    findings.push(...checkFindings);
    if (checkFindings.length === 0 || check.repair === undefined) {
        return repairRunResult(cfg, findings, remainingFindings, changes, warnings, diffs, effects);
    }
    // Split checks expose detect/repair separately, so repair output must be validated by detect().
    try {
        const result = await check.repair({ ...ctx, dryRun: opts.dryRun === true, diff: opts.diff === true }, checkFindings);
        warnings.push(...(result.warnings ?? []));
        diffs.push(...(result.diffs ?? []));
        effects.push(...(result.effects ?? []));
        changes.push(...result.changes);
        const status = result.status ?? "repaired";
        if (status !== "repaired") {
            warnings.push(`${check.id} repair ${status}${result.reason ? `: ${result.reason}` : ""}`);
            return repairRunResult(cfg, findings, remainingFindings, changes, warnings, diffs, effects);
        }
        if (result.config !== undefined && opts.dryRun !== true) {
            cfg = result.config;
        }
        checksRepaired++;
        if (opts.dryRun === true) {
            return repairRunResult(cfg, findings, remainingFindings, changes, warnings, diffs, effects, {
                checksRepaired,
                checksValidated,
            });
        }
        try {
            const validationFindings = await check.detect({ ...ctx, cfg }, createValidationScope(findings));
            remainingFindings.push(...validationFindings);
            checksValidated++;
            if (validationFindings.length > 0) {
                warnings.push(`${check.id} repair left ${validationFindings.length} finding(s)`);
            }
        }
        catch (err) {
            warnings.push(`${check.id} validation failed: ${scrubDoctorErrorMessage(err)}`);
        }
    }
    catch (err) {
        warnings.push(`${check.id} repair failed: ${scrubDoctorErrorMessage(err)}`);
    }
    return repairRunResult(cfg, findings, remainingFindings, changes, warnings, diffs, effects, {
        checksRepaired,
        checksValidated,
    });
}
async function runRunnableHealthCheck(check, ctx, opts) {
    const findings = [];
    const remainingFindings = [];
    const changes = [];
    const warnings = [];
    const diffs = [];
    const effects = [];
    let cfg = ctx.cfg;
    let checksRepaired = 0;
    let checksValidated = 0;
    let result;
    try {
        result = await check.run({
            ...ctx,
            repair: opts.dryRun !== true,
            diff: opts.diff === true,
            previewRepair: opts.dryRun === true,
        });
    }
    catch (err) {
        warnings.push(`${check.id} run failed: ${scrubDoctorErrorMessage(err)}`);
        return repairRunResult(ctx.cfg, findings, remainingFindings, changes, warnings, diffs, effects);
    }
    findings.push(...(result.findings ?? []));
    warnings.push(...(result.warnings ?? []));
    diffs.push(...(result.diffs ?? []));
    effects.push(...(result.effects ?? []));
    const status = result.status ?? "repaired";
    const hasRepairOutput = hasHealthRepairOutput(result);
    // Runnable checks may report "repairable" during dry-run without mutating config.
    if (status === "repairable") {
        changes.push(...(result.changes ?? []));
        return repairRunResult(cfg, findings, remainingFindings, changes, warnings, diffs, effects, {
            checksRepaired: hasRepairOutput ? 1 : 0,
            checksValidated,
        });
    }
    if (status !== "repaired") {
        warnings.push(`${check.id} repair ${status}${result.reason ? `: ${result.reason}` : ""}`);
        return repairRunResult(ctx.cfg, findings, remainingFindings, changes, warnings, diffs, effects);
    }
    if (result.config !== undefined && opts.dryRun !== true) {
        cfg = result.config;
    }
    changes.push(...(result.changes ?? []));
    if (hasRepairOutput) {
        checksRepaired++;
    }
    if (opts.dryRun === true || !hasRepairOutput) {
        return repairRunResult(cfg, findings, remainingFindings, changes, warnings, diffs, effects, {
            checksRepaired,
            checksValidated,
        });
    }
    try {
        const validation = await check.run({
            ...ctx,
            mode: "lint",
            cfg,
            repair: false,
            diff: opts.diff === true,
            previewRepair: false,
        }, createValidationScope(findings));
        remainingFindings.push(...(validation.findings ?? []));
        checksValidated++;
        if (validation.findings !== undefined && validation.findings.length > 0) {
            warnings.push(`${check.id} repair left ${validation.findings.length} finding(s)`);
        }
    }
    catch (err) {
        warnings.push(`${check.id} validation failed: ${scrubDoctorErrorMessage(err)}`);
    }
    return repairRunResult(cfg, findings, remainingFindings, changes, warnings, diffs, effects, {
        checksRepaired,
        checksValidated,
    });
}
// Only non-empty repair effects count as work; a clean detector with status repaired should not.
function hasHealthRepairOutput(result) {
    return (result.config !== undefined ||
        (result.changes?.length ?? 0) > 0 ||
        (result.diffs?.length ?? 0) > 0 ||
        (result.effects?.length ?? 0) > 0);
}
function repairRunResult(config, findings, remainingFindings, changes, warnings, diffs, effects, counts = {}) {
    return {
        config,
        findings,
        remainingFindings,
        changes,
        warnings,
        diffs,
        effects,
        checksRun: 1,
        checksRepaired: counts.checksRepaired ?? 0,
        checksValidated: counts.checksValidated ?? 0,
    };
}
// Re-run only the failing paths/ocPaths after repair to avoid unrelated expensive checks.
function createValidationScope(findings) {
    return {
        findings,
        paths: uniqueDefined(findings.map((finding) => finding.path)),
        ocPaths: uniqueDefined(findings.map((finding) => finding.ocPath)),
    };
}
function uniqueDefined(values) {
    return uniqueStrings(values.filter((value) => value !== undefined));
}
