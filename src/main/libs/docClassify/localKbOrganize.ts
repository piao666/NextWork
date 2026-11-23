import { randomUUID } from 'crypto';

import {
  LOCAL_KB_NEW_CATEGORY_ID,
  LocalKbDocStatus,
  type LocalKbDocument,
  type LocalKbEvent,
  type LocalKbOrganizeSummary,
} from '../../../shared/docClassify/constants';
import type { ChatClient, EmbedClient } from './core/llm';
import { DEFAULT_CLUSTER_DISTANCE, DEFAULT_MAX_TOKENS, embedDocs, prepareDocs, refineEvents, type RefineOptions, tagTypes } from './core/organize';
import { placeOne } from './core/place';
import { DEFAULT_TYPE_VOCAB } from './core/prompts';
import { type Doc, type DocInput, type OrganizeResult, type PlaceDir, PlaceOutcome } from './core/types';
import type { LocalKbSnapshot } from './localKbStore';
import { nearestCategory, OTHER_CATEGORY_NAME, tryChooseCategories } from './newEventCategory';

export type VectorStore = Record<string, number[]>;

export function realCategories(snapshot: LocalKbSnapshot): LocalKbSnapshot['categories'] {
  return snapshot.categories.filter((c) => c.id !== LOCAL_KB_NEW_CATEGORY_ID);
}

export function incrementalCandidates(snapshot: LocalKbSnapshot): LocalKbDocument[] {
  const otherIds = new Set(snapshot.categories.filter((c) => c.name === OTHER_CATEGORY_NAME).map((c) => c.id));
  const otherEvents = new Set(snapshot.events.filter((e) => otherIds.has(e.categoryId)).map((e) => e.id));
  return snapshot.documents.filter((d) => d.status !== LocalKbDocStatus.Manual && (
    d.status === LocalKbDocStatus.New || d.status === LocalKbDocStatus.Pending
    || (d.eventId !== null && otherEvents.has(d.eventId))
  ));
}

function documentsByEvent(documents: LocalKbDocument[]): Map<string, LocalKbDocument[]> {
  const byEvent = new Map<string, LocalKbDocument[]>();
  for (const doc of documents) {
    if (!doc.eventId) continue;
    const group = byEvent.get(doc.eventId);
    if (group) group.push(doc);
    else byEvent.set(doc.eventId, [doc]);
  }
  return byEvent;
}

export function buildPlaceDirs(snapshot: LocalKbSnapshot, excluded = new Set<string>()): PlaceDir[] {
  const eligible = snapshot.documents.filter((d) => !excluded.has(d.id)
    && d.status !== LocalKbDocStatus.New && d.status !== LocalKbDocStatus.Pending);
  const groups = documentsByEvent(eligible);
  return snapshot.events.flatMap((e) => {
    const members = groups.get(e.id);
    return members ? [{ id: e.id, name: e.name, desc: e.desc, files: members.map((d) => d.name) }] : [];
  });
}

interface IncrementalOptions {
  chat: ChatClient;
  embed: EmbedClient;
  signal: AbortSignal;
  maxTokens: RefineOptions['maxTokens'];
  onStep: NonNullable<RefineOptions['onStep']>;
  onProgress: NonNullable<RefineOptions['onProgress']>;
}

export const INCREMENTAL_PLACE_STEP = 'place';
export const CATEGORY_SELECTION_STEP = 'place_category';

/** M2 first places into existing folders, then groups all remaining candidates together. */
export async function organizeIncrementally(
  snapshot: LocalKbSnapshot, vectors: VectorStore, candidateIds: Set<string>, inputs: DocInput[], o: IncrementalOptions,
): Promise<LocalKbOrganizeSummary> {
  if (!inputs.length) return { placed: 0, created: 0 };
  const { chat, embed, signal, onStep, onProgress } = o;
  const prepared = prepareDocs(inputs);
  const byName = new Map(snapshot.documents.map((d) => [d.name, d]));
  onStep('embed');
  const newVectors = await embedDocs(prepared, embed, { signal, onProgress });
  for (const [name, vector] of newVectors) vectors[byName.get(name)!.id] = Array.from(vector);

  const vecOf = (name: string): Float64Array => Float64Array.from(vectors[byName.get(name)!.id] ?? []);
  const dateOf = (name: string): Date => new Date(byName.get(name)!.dateMs);
  const dirs = buildPlaceDirs(snapshot, candidateIds);
  const stillUnplaced: Doc[] = [];
  const proposedNames = new Map<string, string>();
  const formerEvents = new Set<string>();
  const placedIds = new Set<string>();

  const assign = (name: string, eventId: string, reason: string): void => {
    const doc = byName.get(name)!;
    if (doc.eventId && doc.eventId !== eventId) formerEvents.add(doc.eventId);
    Object.assign(doc, { eventId, status: LocalKbDocStatus.Placed, reason, suggestion: null });
  };

  onStep(INCREMENTAL_PLACE_STEP);
  for (const [index, doc] of prepared.entries()) {
    signal.throwIfAborted();
    const sourceId = byName.get(doc.name)!.eventId;
    const decision = await placeOne(doc, dirs.filter((dir) => dir.id !== sourceId), vecOf, dateOf, { chat, signal });
    const target = dirs.find((d) => d.id === decision.targetId);
    if (decision.action === PlaceOutcome.AutoPlace && target) {
      target.files.push(doc.name);
      assign(doc.name, target.id, decision.reason);
      placedIds.add(byName.get(doc.name)!.id);
    } else {
      stillUnplaced.push(doc);
      proposedNames.set(doc.name, decision.newDirName || doc.stem);
    }
    onProgress(INCREMENTAL_PLACE_STEP, index + 1, prepared.length);
  }

  let newEvents: Array<{ name: string; desc: string; files: string[] }> = [];
  if (stillUnplaced.length === 1) {
    const doc = stillUnplaced[0];
    newEvents = [{ name: proposedNames.get(doc.name)!, desc: '', files: [doc.name] }];
  } else if (stillUnplaced.length > 1) {
    const result = await refineEvents(stillUnplaced, newVectors, {
      ...o, threshold: DEFAULT_CLUSTER_DISTANCE, subLimit: Infinity,
    });
    newEvents = result.events.filter((event) => event.files.length > 0);
  }

  // Remove only emptied folders from which this run actually moved documents.
  const dropEmptiedSources = (): void => {
    const used = documentsByEvent(snapshot.documents);
    const emptied = snapshot.events.filter((e) => formerEvents.has(e.id) && !used.has(e.id));
    const emptiedIds = new Set(emptied.map((e) => e.id));
    const affectedCategories = new Set(emptied.map((e) => e.categoryId));
    snapshot.events = snapshot.events.filter((e) => !emptiedIds.has(e.id));
    const usedCategories = new Set(snapshot.events.map((e) => e.categoryId));
    snapshot.categories = snapshot.categories.filter((c) => !affectedCategories.has(c.id) || usedCategories.has(c.id));
  };

  if (newEvents.length) {
    const categories = realCategories(snapshot);
    const groups = documentsByEvent(snapshot.documents);
    onStep(CATEGORY_SELECTION_STEP);
    const choices = await tryChooseCategories({
      chat, signal,
      categories: categories.map((c) => ({
        name: c.name, events: snapshot.events.filter((e) => e.categoryId === c.id).map((e) => e.name),
      })),
      events: newEvents,
    });
    const referenceVectors = choices ? [] : categories.map((c) => ({
      id: c.id,
      vectors: snapshot.events.filter((e) => e.categoryId === c.id)
        .flatMap((e) => groups.get(e.id) ?? [])
        .filter((d) => !candidateIds.has(d.id) || placedIds.has(d.id))
        .map((d) => vectors[d.id] ?? [])
        .filter((vector) => vector.length > 0),
    }));
    const categoryByName = (name: string): string => {
      const existing = realCategories(snapshot).find((c) => c.name === name);
      if (existing) return existing.id;
      const id = randomUUID();
      snapshot.categories.push({ id, name });
      return id;
    };
    newEvents.forEach((event, index) => {
      const choice = choices?.[index];
      const categoryId = choice
        ? (categories[choice.category]?.id ?? categoryByName(choice.newCategoryName))
        : (nearestCategory(event.files.map((name) => vectors[byName.get(name)!.id]), referenceVectors)
          ?? categoryByName(OTHER_CATEGORY_NAME));
      const id = randomUUID();
      snapshot.events.push({ id, categoryId, name: event.name, desc: event.desc || choice?.desc || '', direct: false });
      for (const name of event.files) assign(name, id, '');
      onProgress(CATEGORY_SELECTION_STEP, index + 1, newEvents.length);
    });
  }
  dropEmptiedSources();
  const untyped = prepared.filter((doc) => !byName.get(doc.name)!.type);
  if (untyped.length) {
    try {
      const types = await tagTypes(untyped, DEFAULT_TYPE_VOCAB, { ...o, maxTokens: DEFAULT_MAX_TOKENS.types });
      for (const [name, [type]] of types) byName.get(name)!.type = type;
    } catch (error) {
      signal.throwIfAborted();
      console.warn('[DocClassify] type tagging after organizing failed:', error);
    }
  }
  return { placed: placedIds.size, created: newEvents.length };
}

export function buildFullOrganization(
  snapshot: LocalKbSnapshot, inputs: LocalKbDocument[], result: OrganizeResult, previousVectors: VectorStore,
): { snapshot: LocalKbSnapshot; vectors: VectorStore } {
  const idsByName = new Map(inputs.map((doc) => [doc.name, doc.id]));
  const byId = new Map(result.perDoc.map((row) => [idsByName.get(row.name), row]));
  const vectors: VectorStore = {};
  const documents = snapshot.documents.map((doc) => {
    const row = byId.get(doc.id);
    if (!row) {
      if (previousVectors[doc.id]) vectors[doc.id] = previousVectors[doc.id];
      // Previous folder IDs belong to the old tree, even if a generated ID coincides.
      return doc.eventId || doc.suggestion
        ? { ...doc, eventId: null, status: LocalKbDocStatus.Pending, suggestion: null }
        : { ...doc };
    }
    const vector = result.vectors.get(row.name);
    if (vector) vectors[doc.id] = Array.from(vector);
    return { ...doc, eventId: row.eventId, status: LocalKbDocStatus.Placed, type: row.type, reason: row.typeReason, suggestion: null };
  });
  const usedEvents = new Set(documents.map((doc) => doc.eventId));
  const categories = result.categories.map((cat) => ({ id: `cat-${cat.index}`, name: cat.name }));
  const eventNames = new Map(result.events.map((event) => [event.id, event]));
  const events: LocalKbEvent[] = result.categories.flatMap((category) => category.events.map((event) => ({
    id: event.id, name: event.name, desc: event.desc, categoryId: `cat-${category.index}`, direct: false,
  }))).filter((event) => usedEvents.has(event.id));
  for (const row of result.perDoc) {
    if (row.direct && usedEvents.has(row.eventId)) {
      events.push({
        id: row.eventId, name: row.eventName, desc: eventNames.get(row.eventId)?.desc ?? '',
        categoryId: `cat-${row.categoryIndex}`, direct: true,
      });
    }
  }
  const usedCategories = new Set(events.map((event) => event.categoryId));
  return { snapshot: { documents, events, categories: categories.filter((cat) => usedCategories.has(cat.id)), organizedAt: Date.now() }, vectors };
}
