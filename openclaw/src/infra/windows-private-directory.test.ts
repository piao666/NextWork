import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProfileScopedDirectoryDeps } from "./windows-private-directory.js";

const loader = vi.hoisted(() => ({
  calls: 0,
  require: (id: string): never => {
    loader.calls += 1;
    throw new Error(`Cannot find module '${id}'`);
  },
}));

vi.mock("node:module", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:module")>();
  return { ...actual, createRequire: () => loader.require };
});

type PrivateDirectoryModule = typeof import("./windows-private-directory.js");

async function loadFreshModule(): Promise<PrivateDirectoryModule> {
  vi.resetModules();
  return await import("./windows-private-directory.js");
}

const profile = "C:\\Users\\Alice";
const realPaths = new Map<string, string>([
  ["c:\\users\\alice", profile],
  ["c:\\users\\alice~1", profile],
  ["c:\\users\\alice~1\\appdata\\local\\temp", "C:\\Users\\Alice\\AppData\\Local\\Temp"],
  ["c:\\users\\alice\\appdata\\local\\openclaw", "C:\\Users\\Alice\\AppData\\Local\\openclaw"],
  ["d:\\shared\\temp", "D:\\Shared\\Temp"],
]);
const nativeFailure = new Error("koffi is not available in this build");

function createDeps(overrides: Partial<ProfileScopedDirectoryDeps> = {}) {
  const mkdirSync = vi.fn<(target: string) => void>();
  const rmSync = vi.fn<(target: string) => void>();
  const warn = vi.fn<(message: string) => void>();
  const lstatSync = vi.fn(() => ({ isDirectory: () => true, isSymbolicLink: () => false }));
  const realpathSync = (target: string): string => {
    const resolved = realPaths.get(target.toLowerCase());
    if (!resolved) {
      throw Object.assign(new Error(`ENOENT: ${target}`), { code: "ENOENT" });
    }
    return resolved;
  };
  const deps: ProfileScopedDirectoryDeps = {
    env: { USERPROFILE: profile },
    realpathSync,
    mkdirSync,
    lstatSync,
    rmSync,
    warn,
    ...overrides,
  };
  return { deps, mkdirSync, rmSync, warn, lstatSync };
}

describe("windows private directory profile fallback", () => {
  afterEach(() => {
    loader.calls = 0;
  });

  it("recognizes parents inside the user profile, including 8.3 short names", async () => {
    const { isWindowsPathInsideUserProfile } = await loadFreshModule();
    const { deps } = createDeps();
    expect(
      isWindowsPathInsideUserProfile(
        "C:\\Users\\ALICE~1\\AppData\\Local\\Temp\\openclaw-session-import-1",
        deps,
      ),
    ).toBe(true);
    expect(
      isWindowsPathInsideUserProfile("C:\\Users\\Alice\\AppData\\Local\\openclaw\\stage-1", deps),
    ).toBe(true);
    expect(isWindowsPathInsideUserProfile("C:\\Users\\Alice\\direct-child", deps)).toBe(true);
    expect(isWindowsPathInsideUserProfile("D:\\Shared\\Temp\\openclaw-x", deps)).toBe(false);
    expect(isWindowsPathInsideUserProfile("C:\\Users\\AliceOther\\x", deps)).toBe(false);
    expect(
      isWindowsPathInsideUserProfile("C:\\Users\\Alice\\x", { ...deps, env: {} }),
    ).toBe(false);
    expect(
      isWindowsPathInsideUserProfile("C:\\Users\\Alice\\x", {
        ...deps,
        env: { USERPROFILE: "Users\\Alice" },
      }),
    ).toBe(false);
  });

  it("creates the directory exclusively under the inherited profile ACL", async () => {
    const { createProfileScopedWindowsDirectory } = await loadFreshModule();
    const { deps, mkdirSync, lstatSync, rmSync, warn } = createDeps();
    const directory = "C:\\Users\\ALICE~1\\AppData\\Local\\Temp\\openclaw-session-import-1";
    createProfileScopedWindowsDirectory(directory, nativeFailure, deps);
    expect(mkdirSync).toHaveBeenCalledExactlyOnceWith(directory);
    expect(lstatSync).toHaveBeenCalledExactlyOnceWith(directory);
    expect(rmSync).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]?.[0]).toContain(nativeFailure.message);
    expect(warn.mock.calls[0]?.[0]).toContain("C:\\Users\\ALICE~1\\AppData\\Local\\Temp");
  });

  it("warns once per process across fallback creations", async () => {
    const { createProfileScopedWindowsDirectory } = await loadFreshModule();
    const { deps, warn } = createDeps();
    createProfileScopedWindowsDirectory("C:\\Users\\Alice\\AppData\\Local\\openclaw\\a", nativeFailure, deps);
    createProfileScopedWindowsDirectory("C:\\Users\\Alice\\AppData\\Local\\openclaw\\b", nativeFailure, deps);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("stays fail-closed outside the user profile", async () => {
    const { createProfileScopedWindowsDirectory } = await loadFreshModule();
    const { deps, mkdirSync, warn } = createDeps();
    let error: unknown;
    try {
      createProfileScopedWindowsDirectory("D:\\Shared\\Temp\\openclaw-x", nativeFailure, deps);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("outside the user profile");
    expect((error as Error).message).toContain("D:\\Shared\\Temp\\openclaw-x");
    expect((error as Error & { cause?: unknown }).cause).toBe(nativeFailure);
    expect(mkdirSync).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("propagates exclusive creation failures such as EEXIST", async () => {
    const { createProfileScopedWindowsDirectory } = await loadFreshModule();
    const exists = Object.assign(new Error("EEXIST: file already exists"), { code: "EEXIST" });
    const { deps, rmSync } = createDeps({
      mkdirSync: () => {
        throw exists;
      },
    });
    expect(() =>
      createProfileScopedWindowsDirectory("C:\\Users\\Alice\\AppData\\Local\\openclaw\\a", nativeFailure, deps),
    ).toThrow(exists);
    expect(rmSync).not.toHaveBeenCalled();
  });

  it("removes and rejects a created path that is no longer a plain directory", async () => {
    const { createProfileScopedWindowsDirectory } = await loadFreshModule();
    const { deps, rmSync } = createDeps({
      lstatSync: () => ({ isDirectory: () => true, isSymbolicLink: () => true }),
    });
    const directory = "C:\\Users\\Alice\\AppData\\Local\\openclaw\\linked";
    expect(() => createProfileScopedWindowsDirectory(directory, nativeFailure, deps)).toThrow(
      /changed after creation/u,
    );
    expect(rmSync).toHaveBeenCalledExactlyOnceWith(directory);
  });

  it("routes a native helper load failure to the profile fallback exactly once", async () => {
    const { createPrivateWindowsDirectory } = await loadFreshModule();
    const previousProfile = process.env.USERPROFILE;
    delete process.env.USERPROFILE;
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        let error: unknown;
        try {
          createPrivateWindowsDirectory("D:\\Shared\\Temp\\openclaw-x");
        } catch (caught) {
          error = caught;
        }
        expect((error as Error).message).toContain("outside the user profile");
        expect((error as Error & { cause?: Error }).cause?.message).toBe(
          "Cannot find module 'koffi'",
        );
      }
      expect(loader.calls).toBe(1);
    } finally {
      if (previousProfile === undefined) {
        delete process.env.USERPROFILE;
      } else {
        process.env.USERPROFILE = previousProfile;
      }
    }
  });
});
