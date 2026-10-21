# Artifact file icons

Source: the user-supplied Alibaba Iconfont project 5158110 snapshot, retrieved on 2026-10-20:

```text
https://at.alicdn.com/t/c/font_5158110_iwz75rer3r.js
```

These SVG files are extracted from the snapshot's `symbol` elements without executing its JavaScript. Preserve the original paths, viewBox, and colors. Runtime rendering loads local SVG files, not the CDN script or a remote font.

Final artifact cards use the 14 `icon-*_da` symbols. Inline file links use the corresponding `icon-icon_*` symbols; the small SVG symbol is named `icon-icon_svg`. The small IDs are not formed by simply removing `_da` from the large IDs.

The mapping lives in `src/renderer/components/artifacts/artifactIconPolicy.ts`. Update both variants together and keep unrecognized-file and directory handling intact. These assets do not replace the global icon font or unrelated attachment/navigation icons.
