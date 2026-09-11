import { isVolatileBackupPath } from "./backup-volatile-filter.js";
const VOLATILE_BACKUP_SYNTHETIC_STAT = {
    isBlockDevice: () => false,
    isCharacterDevice: () => false,
    isDirectory: () => false,
    isFIFO: () => false,
    isFile: () => false,
    isSocket: () => false,
    isSymbolicLink: () => false,
};
class BackupVolatileStatCache extends Map {
    volatilePlan;
    constructor(volatilePlan) {
        super();
        this.volatilePlan = volatilePlan;
    }
    get(key) {
        const cached = super.get(key);
        if (cached) {
            return cached;
        }
        // node-tar consults this cache before lstat. Synthetic hits let known
        // volatile paths disappear during a live backup without aborting it.
        return isVolatileBackupPath(key, this.volatilePlan)
            ? VOLATILE_BACKUP_SYNTHETIC_STAT
            : undefined;
    }
}
// node-tar emits hardlink entries when this cache returns an earlier inode path.
// Suppressing both reads and writes keeps every backup entry independently restorable.
class BackupLinkCache extends Map {
    get(_key) {
        return undefined;
    }
    set(_key, _value) {
        return this;
    }
}
export function createBackupVolatileStatCache(volatilePlan) {
    return new BackupVolatileStatCache(volatilePlan);
}
export function createBackupLinkCache() {
    return new BackupLinkCache();
}
