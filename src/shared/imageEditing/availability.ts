interface ImageEditMediaSelection {
  mode: 'auto' | 'image' | 'video' | 'none';
  modelId?: string;
  imageModelId?: string;
}

export function hasImageEditModel(selection?: ImageEditMediaSelection): boolean {
  return !!selection && selection.mode !== 'none'
    && !!(selection.imageModelId || (selection.mode === 'image' && selection.modelId));
}
