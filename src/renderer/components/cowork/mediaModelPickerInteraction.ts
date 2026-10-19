export type MediaPickerTab = 'image' | 'video';

export type SplitMediaPickerState = {
  activeTab: MediaPickerTab;
  isOpen: boolean;
};

export const resolveSplitMediaPickerState = (
  current: SplitMediaPickerState,
  requestedTab: MediaPickerTab,
): SplitMediaPickerState => ({
  activeTab: requestedTab,
  isOpen: !(current.isOpen && current.activeTab === requestedTab),
});
