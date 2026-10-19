import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
let createDirectory: ((directoryPath: string) => void) | undefined;
let nativeHelperFailure: Error | undefined;
let profileFallbackWarned = false;

function loadPrivateDirectoryCreator(): (directoryPath: string) => void {
  const koffi: typeof import("koffi").default = require("koffi");
  const kernel32 = koffi.load("kernel32.dll");
  const advapi32 = koffi.load("advapi32.dll");
  const attributes = koffi.struct({
    length: "uint32_t",
    descriptor: "void *",
    inheritHandle: "int32_t",
  });
  const getLastError = kernel32.func("uint32_t __stdcall GetLastError()");
  const getCurrentProcess = kernel32.func("void * __stdcall GetCurrentProcess()");
  const closeHandle = kernel32.func("int32_t __stdcall CloseHandle(void *handle)");
  const localFree = kernel32.func("void * __stdcall LocalFree(void *memory)");
  const openToken = advapi32.func(
    "int32_t __stdcall OpenProcessToken(void *process, uint32_t access, _Out_ void **token)",
  );
  const getTokenInformation = advapi32.func(
    "int32_t __stdcall GetTokenInformation(void *token, int32_t informationClass, _Out_ void *information, uint32_t length, _Out_ uint32_t *required)",
  );
  const convertSid = advapi32.func(
    "int32_t __stdcall ConvertSidToStringSidW(void *sid, _Out_ void **text)",
  );
  const convertDescriptor = advapi32.func(
    "int32_t __stdcall ConvertStringSecurityDescriptorToSecurityDescriptorW(str16 text, uint32_t revision, _Out_ void **descriptor, void *size)",
  );
  const create = kernel32.func("__stdcall", "CreateDirectoryW", "int32_t", [
    "str16",
    koffi.pointer(attributes),
  ]);
  const failure = (operation: string) => {
    const errorCode: number = getLastError();
    return Object.assign(new Error(`${operation} failed (Win32 error ${errorCode})`), {
      code: errorCode === 80 || errorCode === 183 ? "EEXIST" : "EIO",
      errno: errorCode,
    });
  };

  return (directoryPath) => {
    const token: [bigint | null] = [null];
    const sidText: [bigint | null] = [null];
    const descriptor: [bigint | null] = [null];
    // Read the primary token on each call; directory ownership belongs to the
    // creating process, not to a username or an environment-provided SID.
    if (!openToken(getCurrentProcess(), 0x0008, token)) {
      throw failure("OpenProcessToken");
    }
    try {
      const required: [number] = [0];
      getTokenInformation(token[0], 1, null, 0, required);
      if (getLastError() !== 122 || required[0] === 0) {
        throw failure("GetTokenInformation(size)");
      }
      const user = Buffer.alloc(required[0]);
      if (!getTokenInformation(token[0], 1, user, user.length, required)) {
        throw failure("GetTokenInformation");
      }
      // TOKEN_USER begins with SID_AND_ATTRIBUTES, whose first field is PSID.
      if (!convertSid(koffi.decode(user, "void *"), sidText)) {
        throw failure("ConvertSidToStringSidW");
      }
      const sid: string = koffi.decode(sidText[0], "char16_t", -1);
      const sddl = `O:${sid}D:P(A;OICI;FA;;;${sid})(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)`;
      if (!convertDescriptor(sddl, 1, descriptor, null)) {
        throw failure("ConvertStringSecurityDescriptorToSecurityDescriptorW");
      }
      // Apply the protected, inheritable DACL during exclusive creation. A
      // create-then-ACL sequence exposes a race and accepts attacker-owned paths.
      if (
        !create(path.toNamespacedPath(path.resolve(directoryPath)), {
          length: koffi.sizeof(attributes),
          descriptor: descriptor[0],
          inheritHandle: 0,
        })
      ) {
        throw failure(`CreateDirectoryW(${directoryPath})`);
      }
    } finally {
      if (descriptor[0] !== null) {
        localFree(descriptor[0]);
      }
      if (sidText[0] !== null) {
        localFree(sidText[0]);
      }
      closeHandle(token[0]);
    }
  };
}

// LobsterAI: the desktop runtime used to ship Koffi as a stub, and security
// software can refuse to load its native addon. %USERPROFILE% (which contains
// %LOCALAPPDATA% and the user's %TEMP%) already limits access to the owner,
// SYSTEM and Administrators, so exclusive creation there inherits an equivalent
// DACL. Every other root keeps the fail-closed native path.
export type ProfileScopedDirectoryDeps = {
  env?: NodeJS.ProcessEnv;
  realpathSync?: (target: string) => string;
  mkdirSync?: (target: string) => void;
  lstatSync?: (target: string) => { isDirectory(): boolean; isSymbolicLink(): boolean };
  rmSync?: (target: string) => void;
  warn?: (message: string) => void;
};

function canonicalWindowsPath(target: string, realpathSync: (target: string) => string): string {
  let resolved = path.win32.resolve(target);
  try {
    // Real paths expand 8.3 short names such as C:\Users\WANGHO~1 from os.tmpdir().
    resolved = realpathSync(resolved);
  } catch {
    // A missing path keeps its lexical form; creation reports the real failure.
  }
  return path.win32.normalize(resolved).replace(/[\\/]+$/u, "").toLowerCase();
}

export function isWindowsPathInsideUserProfile(
  directoryPath: string,
  deps: Pick<ProfileScopedDirectoryDeps, "env" | "realpathSync"> = {},
): boolean {
  const profile = (deps.env ?? process.env).USERPROFILE?.trim();
  if (!profile || !path.win32.isAbsolute(profile)) {
    return false;
  }
  const realpathSync = deps.realpathSync ?? fs.realpathSync.native;
  const root = canonicalWindowsPath(profile, realpathSync);
  const parent = canonicalWindowsPath(
    path.win32.dirname(path.win32.resolve(directoryPath)),
    realpathSync,
  );
  return parent === root || parent.startsWith(`${root}\\`);
}

export function createProfileScopedWindowsDirectory(
  directoryPath: string,
  nativeFailure: Error,
  deps: ProfileScopedDirectoryDeps = {},
): void {
  if (!isWindowsPathInsideUserProfile(directoryPath, deps)) {
    throw new Error(
      `Unable to create private Windows directory outside the user profile without the native helper: ${directoryPath}`,
      { cause: nativeFailure },
    );
  }
  if (!profileFallbackWarned) {
    profileFallbackWarned = true;
    (deps.warn ?? console.warn)(
      `[openclaw] Native private directory helper unavailable (${nativeFailure.message}); ` +
        `relying on the inherited user profile ACL under ${path.win32.dirname(directoryPath)}`,
    );
  }
  const mkdirSync: (target: string) => void = deps.mkdirSync ?? fs.mkdirSync;
  const lstatSync: (target: string) => { isDirectory(): boolean; isSymbolicLink(): boolean } =
    deps.lstatSync ?? fs.lstatSync;
  const rmSync: (target: string) => void =
    deps.rmSync ?? ((target) => fs.rmSync(target, { force: true }));
  // Exclusive creation preserves EEXIST semantics; the parent DACL supplies protection.
  mkdirSync(directoryPath);
  const created = lstatSync(directoryPath);
  if (!created.isDirectory() || created.isSymbolicLink()) {
    rmSync(directoryPath);
    throw new Error(`Private Windows directory changed after creation: ${directoryPath}`);
  }
}

export function createPrivateWindowsDirectory(directoryPath: string): void {
  if (!createDirectory && !nativeHelperFailure) {
    try {
      createDirectory = loadPrivateDirectoryCreator();
    } catch (error) {
      nativeHelperFailure = error instanceof Error ? error : new Error(String(error));
    }
  }
  if (createDirectory) {
    createDirectory(directoryPath);
    return;
  }
  createProfileScopedWindowsDirectory(directoryPath, nativeHelperFailure as Error);
}
