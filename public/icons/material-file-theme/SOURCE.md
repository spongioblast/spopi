# File-type icons

The glyphs in `public/app/editor/file-type-glyphs.js` are original drawings
made for SPOPI. They are not copied from vscode-material-icon-theme or any
other icon set, and this directory does not vendor upstream files.

An earlier note in this file described the icons as a Material Icon Theme
vocabulary. That description was wrong for the current set: the shapes are
SPOPI's own, drawn to stay distinct at 16px. `file-type-icons.js` resolves a
name to one of those glyphs and builds a trusted inline SVG. Nothing is
fetched at runtime.

Action controls stay in `public/app/ui/icons.js` and do not use these glyphs.
