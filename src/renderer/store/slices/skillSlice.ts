import { createSlice, PayloadAction } from '@reduxjs/toolkit';

import { isHiddenCSkill } from '../../services/skill';
import { Skill } from '../../types/skill';
const PERSISTED_SKILL_KEY_RENAMES: Readonly<Record<string, string>> = {
  '88char-search': '88',
  remotion: 'remotion-best-practices',
  'technology-news-search': 'technology-search',
};

export const normalizePersistedSkillKey = (skillKey: string): string => (
  PERSISTED_SKILL_KEY_RENAMES[skillKey] ?? skillKey
);

export const normalizePersistedSkillKeys = (skillKeys: string[]): string[] => (
  [...new Set(skillKeys.map(normalizePersistedSkillKey))]
);


interface SkillState {
  skills: Skill[];
  activeSkillIds: string[]; // Currently selected skills for conversation (multi-select)
}

const initialState: SkillState = {
  skills: [],
  activeSkillIds: [],
};

const skillSlice = createSlice({
  name: 'skill',
  initialState,
  reducers: {
    setSkills: (state, action: PayloadAction<Skill[]>) => {
      const uniqueSkills = new Map<string, Skill>();
      const duplicateSkillKeys = new Set<string>();

      for (const skill of action.payload) {
        if (isHiddenCSkill(skill.skillKey, skill.name)) {
          continue;
        }
        if (uniqueSkills.has(skill.skillKey)) {
          duplicateSkillKeys.add(skill.skillKey);
          continue;
        }
        uniqueSkills.set(skill.skillKey, skill);
      }

      if (duplicateSkillKeys.size > 0) {
        console.warn('[SkillSlice] Removed duplicated skills:', Array.from(duplicateSkillKeys).join(', '));
      }

      const deduplicatedSkills = Array.from(uniqueSkills.values());
      state.skills = deduplicatedSkills;
      // Remove any active skill IDs that no longer exist
      state.activeSkillIds = state.activeSkillIds.filter(skillKey =>
        deduplicatedSkills.some(skill => skill.skillKey === skillKey)
      );
    },
    addSkill: (state, action: PayloadAction<Skill>) => {
      if (isHiddenCSkill(action.payload.skillKey, action.payload.name)) {
        return;
      }
      state.skills.push(action.payload);
    },
    updateSkill: (state, action: PayloadAction<{ skillKey: string; updates: Partial<Skill> }>) => {
      const index = state.skills.findIndex(skill => skill.skillKey === action.payload.skillKey);
      if (index !== -1) {
        state.skills[index] = { ...state.skills[index], ...action.payload.updates };
      }
    },
    deleteSkill: (state, action: PayloadAction<string>) => {
      state.skills = state.skills.filter(skill => skill.skillKey !== action.payload);
      state.activeSkillIds = state.activeSkillIds.filter(skillKey => skillKey !== action.payload);
    },
    toggleSkill: (state, action: PayloadAction<string>) => {
      const skill = state.skills.find(candidate => candidate.skillKey === action.payload);
      if (skill) {
        skill.enabled = !skill.enabled;
      }
    },
    toggleActiveSkill: (state, action: PayloadAction<string>) => {
      const index = state.activeSkillIds.indexOf(action.payload);
      if (index === -1) {
        state.activeSkillIds.push(action.payload);
      } else {
        state.activeSkillIds.splice(index, 1);
      }
    },
    setActiveSkillIds: (state, action: PayloadAction<string[]>) => {
      state.activeSkillIds = normalizePersistedSkillKeys(action.payload);
    },
    clearActiveSkills: (state) => {
      state.activeSkillIds = [];
    },
  },
});

export const {
  setSkills,
  addSkill,
  updateSkill,
  deleteSkill,
  toggleSkill,
  toggleActiveSkill,
  setActiveSkillIds,
  clearActiveSkills,
} = skillSlice.actions;

export default skillSlice.reducer;
