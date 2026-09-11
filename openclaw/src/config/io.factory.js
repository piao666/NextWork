import { createConfigIoContext } from "./io.context.js";
import { loadConfigFromContext } from "./io.load.js";
import { promoteConfigSnapshotToLastKnownGoodCore, recoverConfigFromLastKnownGoodCore, } from "./io.observe-recovery.js";
import { recoverConfigFromJsonRootSuffixWithContext } from "./io.recovery.js";
import { readBestEffortConfigSnapshotFromContext, readConfigFileSnapshotForWriteFromContext, readConfigFileSnapshotFromContext, readConfigFileSnapshotInternal, readConfigFileSnapshotWithPluginMetadataFromContext, readSourceConfigBestEffortFromContext, } from "./io.snapshot.js";
export function createConfigIO(options = {}) {
    const context = createConfigIoContext(options);
    const readInternal = () => readConfigFileSnapshotInternal(context);
    return {
        configPath: context.configPath,
        env: context.deps.env,
        logger: context.deps.logger,
        loadConfig: (loadOptions) => loadConfigFromContext(context, loadOptions),
        readBestEffortConfig: async () => (await readBestEffortConfigSnapshotFromContext(context)).config,
        readBestEffortConfigSnapshot: () => readBestEffortConfigSnapshotFromContext(context),
        readSourceConfigBestEffort: () => readSourceConfigBestEffortFromContext(context),
        readConfigFileSnapshot: (readOptions = {}) => readConfigFileSnapshotFromContext(context, readOptions),
        readConfigFileSnapshotWithPluginMetadata: (readOptions = {}) => readConfigFileSnapshotWithPluginMetadataFromContext(context, readOptions),
        readConfigFileSnapshotForWrite: () => readConfigFileSnapshotForWriteFromContext(context),
        promoteConfigSnapshotToLastKnownGood: (snapshot) => promoteConfigSnapshotToLastKnownGoodCore({
            deps: context.deps,
            snapshot,
            logger: context.deps.logger,
        }),
        recoverConfigFromLastKnownGood: (params) => recoverConfigFromLastKnownGoodCore({
            deps: context.deps,
            snapshot: params.snapshot,
            reason: params.reason,
            prepareCandidate: context.prepareRecoveryBackupCandidate,
        }),
        recoverConfigFromJsonRootSuffix: (snapshot) => recoverConfigFromJsonRootSuffixWithContext(context, snapshot),
        writeConfigFile: async (config, writeOptions = {}) => {
            const { writeConfigFileFromContext } = await import("./io.write.js");
            return writeConfigFileFromContext(context, config, writeOptions, readInternal);
        },
    };
}
