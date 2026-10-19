import { describe, expect, test } from 'vitest';

import type { InstalledKitRecord } from '../../shared/kit/constants';
import { SkinWorkflowKind } from '../../shared/skin/constants';
import { SkinPackKitId } from '../../shared/skin/kit';
import { MediaSelectionMode } from '../mediaGenerationPolicy';
import { SkinWorkflowRegistry } from './skinWorkflowRegistry';

const installedSkinKit: InstalledKitRecord = {
  id: SkinPackKitId.BuiltIn,
  version: '0.1.0',
  installedAt: 1,
  workflowKind: SkinWorkflowKind.SkinPack,
  skills: null,
  mcpServers: [],
  connectors: [],
};

const createRegistry = (parents: Record<string, string | null> = {}) => (
  new SkinWorkflowRegistry({
    getInstalledKits: () => ({
      [SkinPackKitId.BuiltIn]: installedSkinKit,
    }),
    getParentSessionId: sessionId => parents[sessionId] ?? null,
  })
);

describe('skin workflow registry', () => {
  test('activates only the selected trusted built-in skin Kit', () => {
    const registry = createRegistry();

    expect(registry.prepareTurn({
      sessionId: 'untrusted',
      kitIds: ['another-kit'],
      mediaGenerationEntitled: true,
      mediaSelection: { mode: MediaSelectionMode.Auto },
    })).toEqual({
      mediaSelection: { mode: MediaSelectionMode.Auto },
    });

    expect(registry.prepareTurn({
      sessionId: 'trusted',
      kitIds: [SkinPackKitId.BuiltIn],
      mediaGenerationEntitled: true,
      mediaSelection: {
        mode: MediaSelectionMode.Auto,
        imageModelId: 'image-model',
        modelName: 'Image model',
      },
    })).toEqual({
      workflowKind: SkinWorkflowKind.SkinPack,
      mediaSelection: {
        mode: MediaSelectionMode.Image,
        imageModelId: 'image-model',
        modelName: 'Image model',
      },
    });
  });

  test('keeps a user-selected image model when subscription generation is unavailable', () => {
    const registry = createRegistry();

    expect(registry.prepareTurn({
      sessionId: 'newapi-route',
      kitIds: [SkinPackKitId.BuiltIn],
      mediaGenerationEntitled: false,
      mediaSelection: {
        mode: MediaSelectionMode.Image,
        modelId: 'g-image-2',
        modelName: 'g-image-2',
      },
    })).toEqual({
      workflowKind: SkinWorkflowKind.SkinPack,
      mediaSelection: {
        mode: MediaSelectionMode.Image,
        imageModelId: 'g-image-2',
        modelName: 'g-image-2',
      },
    });
  });

  test('keeps the image route when no subscription or fixed model is available', () => {
    const registry = createRegistry();

    expect(registry.prepareTurn({
      sessionId: 'native-route',
      kitIds: [SkinPackKitId.BuiltIn],
      mediaGenerationEntitled: false,
    })).toEqual({
      workflowKind: SkinWorkflowKind.SkinPack,
      mediaSelection: {
        mode: MediaSelectionMode.Image,
      },
    });
  });

  test('preserves workflow state across runtime completion and resolves child sessions', () => {
    const registry = createRegistry({ child: 'parent' });
    registry.prepareTurn({
      sessionId: 'parent',
      kitIds: [SkinPackKitId.BuiltIn],
      mediaGenerationEntitled: false,
    });
    registry.recordDraft('child', 'skin-one');

    registry.handleRuntimeComplete('parent');

    expect(registry.resolve('child')).toMatchObject({
      ownerSessionId: 'parent',
      state: {
        draftSkinId: 'skin-one',
      },
    });

    registry.finishWorkflow('child');
    expect(registry.resolve('parent')).toBeUndefined();
  });

  test('preserves an active draft when a later turn omits the Kit', () => {
    const registry = createRegistry();
    const input = {
      sessionId: 'continued-kit-session',
      kitIds: [SkinPackKitId.BuiltIn],
      mediaGenerationEntitled: true,
      mediaSelection: { mode: MediaSelectionMode.Image },
    };

    registry.prepareTurn(input);
    registry.recordDraft(input.sessionId, 'skin-one');
    registry.prepareTurn({
      sessionId: input.sessionId,
      mediaGenerationEntitled: true,
      mediaSelection: { mode: MediaSelectionMode.Auto },
    });

    expect(registry.resolve(input.sessionId)?.state.draftSkinId).toBe('skin-one');
  });

  test('preserves a trusted workflow when a follow-up turn omits the Kit', () => {
    const registry = createRegistry();
    registry.prepareTurn({
      sessionId: 'clarification-session',
      kitIds: [SkinPackKitId.BuiltIn],
      mediaGenerationEntitled: true,
      mediaSelection: { mode: MediaSelectionMode.Auto },
    });

    expect(registry.prepareTurn({
      sessionId: 'clarification-session',
      mediaGenerationEntitled: true,
      mediaSelection: { mode: MediaSelectionMode.Auto },
    })).toEqual({
      workflowKind: SkinWorkflowKind.SkinPack,
      mediaSelection: { mode: MediaSelectionMode.Image },
    });
    expect(registry.resolve('clarification-session')?.state.workflowKind)
      .toBe(SkinWorkflowKind.SkinPack);

    registry.finishWorkflow('clarification-session');
    expect(registry.prepareTurn({
      sessionId: 'clarification-session',
      mediaGenerationEntitled: false,
    })).toEqual({ mediaSelection: undefined });
  });

  test('keeps workflow state across runtime errors and clears it on session deletion', () => {
    const registry = createRegistry();
    const prepare = (sessionId: string) => registry.prepareTurn({
      sessionId,
      kitIds: [SkinPackKitId.BuiltIn],
      mediaGenerationEntitled: false,
    });

    prepare('error-session');
    registry.handleRuntimeError('error-session');
    // A transient runtime error (rate limit, media failure) must not abort the
    // draft transaction: the agent needs register_asset/apply on a later turn.
    expect(registry.resolve('error-session')?.state.workflowKind)
      .toBe(SkinWorkflowKind.SkinPack);

    prepare('deleted-session');
    registry.handleSessionDeleted('deleted-session');
    expect(registry.resolve('deleted-session')).toBeUndefined();
  });
});
