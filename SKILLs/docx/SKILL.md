---
name: docx
description: 'Word documents (.docx): create, edit, analyze, tracked changes, comments. Do not use for spreadsheets, presentations, or PDFs.'
license: Proprietary. LICENSE.txt has complete terms
official: true
---

# DOCX creation, editing, and analysis

## Never quit Office COM (hard rule)

**Never** create an Office COM object (`New-Object -ComObject Word.Application` / `PowerPoint.Application` / `Excel.Application`, `GetTypeFromProgID`, or `CreateObject`) and then call `Application.Quit()`.

Why: on Windows these applications are **single-instance COM servers**. When the user already has Word open, COM attaches to **the user's running instance**, and `Quit()` closes the user's application window — the document they are editing and any unsaved changes are lost. This is a real incident (2026-11-18): running a task closed the customer's open presentation.

Do this instead:

- Work on file contents with python-docx / docx-js (or this skill's scripts). Office does not need to be running.
- Render previews or PDFs with Edge headless, e.g. `msedge --headless --print-to-pdf="out.pdf" "file:///<abs>/page.html"`.
- If COM is truly required: only call `Document.Close()` on the document you opened, **never `Application.Quit()`**. Probe first with `[Runtime.InteropServices.Marshal]::GetActiveObject('Word.Application')` and, when an instance exists, operate only on your own document.

The exec layer enforces this: a command that combines Office COM creation with `Quit` is rejected before it runs.

## Overview

A user may ask you to create, edit, or analyze the contents of a .docx file. A .docx file is essentially a ZIP archive containing XML files and other resources that you can read or edit. You have different tools and workflows available for different tasks.

## Workflow Decision Tree

### Reading/Analyzing Content
Use "Text extraction" or "Raw XML access" sections below

### Creating New Document
Use "Creating a new Word document" workflow

### Editing Existing Document
- **A document you generated earlier in this same task**
  Do NOT reopen it as raw XML. Change the docx-js source and re-export with `Packer.toBuffer()`.

- **Your own document + simple changes**
  Use "Basic OOXML editing" workflow

- **Someone else's document**
  Use **"Redlining workflow"** (recommended default)

- **Legal, academic, business, or government docs**
  Use **"Redlining workflow"** (required)

## Reading and analyzing content

### Text extraction
`pandoc` is not available in this environment (see Dependencies). To read the text
contents of a document, load it with `jszip` — which ships with the bundled `docx`
package — and parse `word/document.xml`:

```js
const fs = require('fs');
const JSZip = require('jszip');

(async () => {
  const zip = await JSZip.loadAsync(fs.readFileSync('path-to-file.docx'));
  const xml = await zip.file('word/document.xml').async('string');
  // Body text lives in <w:t> elements; strip the tags for a plain-text view.
  console.log(xml.replace(/<[^>]+>/g, '').trim());
})();
```

Save this as a `.js` file and run it with `node your-script.js`.

### Raw XML access
You need raw XML access for: comments, complex formatting, document structure, embedded media, and metadata. For any of these features, you'll need to unpack a document and read its raw XML contents.

#### Unpacking a file
`python ooxml/scripts/unpack.py` cannot run in this environment (see Dependencies). Use
`jszip` instead: load the `.docx`, then write each entry out to a directory with
`fs.writeFileSync(path.join(outDir, name), await entry.async('nodebuffer'))`. Repacking is
the same in reverse — merge the edited entries into a fresh zip and write it to disk.

#### Key file structures
* `word/document.xml` - Main document contents
* `word/comments.xml` - Comments referenced in document.xml
* `word/media/` - Embedded images and media files
* Tracked changes use `<w:ins>` (insertions) and `<w:del>` (deletions) tags

## Creating a new Word document

When creating a new Word document from scratch, use **docx-js**, which allows you to create Word documents using JavaScript/TypeScript.

**NEVER assemble `word/document.xml` by hand, by string concatenation, or by templating.**
A single malformed element - most often a bare numeric tag such as `<0/>` emitted from a
chapter loop - makes the whole file unopenable: Word, the in-app preview and every XML
parser reject it with `StartTag: invalid element name`. docx-js emits well-formed
`w:`-namespaced XML for you, and there is no case where writing that XML yourself is
needed to create a new document.

### Workflow
1. **MANDATORY - READ ENTIRE FILE**: Read [`docx-js.md`](docx-js.md) (~500 lines) completely from start to finish. **NEVER set any range limits when reading this file.** Read the full file content for detailed syntax, critical formatting rules, and best practices before proceeding with document creation.
2. Create a JavaScript/TypeScript file using Document, Paragraph, TextRun components (You can assume all dependencies are installed, but if not, refer to the dependencies section below)
3. Export as .docx using Packer.toBuffer()
4. **MANDATORY - validate the file before reporting it** (see "Validating the output"). A document that fails validation is not a deliverable - fix the generator and re-export.

## Editing an existing Word document

**The Python Document library below cannot run in this environment** — `scripts/document.py`,
`scripts/utilities.py` and everything under `ooxml/scripts` import `defusedxml`, which is not
bundled and cannot be installed (see Dependencies). Do not try to install it.

To edit an existing `.docx`, work on the OOXML directly with `jszip`: load the file, modify
`word/document.xml` (and the other parts you need), then write every entry back out as a zip.
Unpack it first if that is easier to reason about — same approach as "Unpacking a file".

### Workflow
1. **MANDATORY - READ ENTIRE FILE**: Read [`ooxml.md`](ooxml.md) (~600 lines) completely from start to finish. **NEVER set any range limits when reading this file.** It documents the OOXML structures you will be editing by hand.
2. Unpack the document with `jszip` (the bundled `ooxml/scripts/unpack.py` needs `defusedxml`).
3. Edit the XML in `word/document.xml` — see the "Document Library" section in `ooxml.md` for the element patterns.
4. Repack it into a `.docx` with `jszip`.
5. **MANDATORY - validate the file before reporting it** (see "Validating the output").

**CRITICAL**: when editing XML directly, only modify elements that already exist. Never
emit a bare numeric tag or a tag without a namespace prefix - `<0/>` and the like are
invalid XML and corrupt the entire document.

## Redlining workflow for document review

This workflow allows you to plan comprehensive tracked changes using markdown before implementing them in OOXML. **CRITICAL**: For complete tracked changes, you must implement ALL changes systematically.

**Batching Strategy**: Group related changes into batches of 3-10 changes. This makes debugging manageable while maintaining efficiency. Test each batch before moving to the next.

**Principle: Minimal, Precise Edits**
When implementing tracked changes, only mark text that actually changes. Repeating unchanged text makes edits harder to review and appears unprofessional. Break replacements into: [unchanged text] + [deletion] + [insertion] + [unchanged text]. Preserve the original run's RSID for unchanged text by extracting the `<w:r>` element from the original and reusing it.

Example - Changing "30 days" to "60 days" in a sentence:
```python
# BAD - Replaces entire sentence
'<w:del><w:r><w:delText>The term is 30 days.</w:delText></w:r></w:del><w:ins><w:r><w:t>The term is 60 days.</w:t></w:r></w:ins>'

# GOOD - Only marks what changed, preserves original <w:r> for unchanged text
'<w:r w:rsidR="00AB12CD"><w:t>The term is </w:t></w:r><w:del><w:r><w:delText>30</w:delText></w:r></w:del><w:ins><w:r><w:t>60</w:t></w:r></w:ins><w:r w:rsidR="00AB12CD"><w:t> days.</w:t></w:r>'
```

### Tracked changes workflow

1. **Get the current text**: `pandoc` is unavailable here. Read `word/document.xml` with
   `jszip` instead (see "Text extraction" above) and work from that raw XML.

2. **Identify and group changes**: Review the document and identify ALL changes needed, organizing them into logical batches:

   **Location methods** (for finding changes in XML):
   - Section/heading numbers (e.g., "Section 3.2", "Article IV")
   - Paragraph identifiers if numbered
   - Grep patterns with unique surrounding text
   - Document structure (e.g., "first paragraph", "signature block")
   - **DO NOT use markdown line numbers** - they don't map to XML structure

   **Batch organization** (group 3-10 related changes per batch):
   - By section: "Batch 1: Section 2 amendments", "Batch 2: Section 5 updates"
   - By type: "Batch 1: Date corrections", "Batch 2: Party name changes"
   - By complexity: Start with simple text replacements, then tackle complex structural changes
   - Sequential: "Batch 1: Pages 1-3", "Batch 2: Pages 4-6"

3. **Read documentation and unpack**:
   - **MANDATORY - READ ENTIRE FILE**: Read [`ooxml.md`](ooxml.md) (~600 lines) completely from start to finish. **NEVER set any range limits when reading this file.** Pay special attention to the "Document Library" and "Tracked Change Patterns" sections.
   - **Unpack the document**: use `jszip` (the bundled `ooxml/scripts/unpack.py` needs `defusedxml`, which is unavailable)
   - **Note the suggested RSID**: The unpack script will suggest an RSID to use for your tracked changes. Copy this RSID for use in step 4b.

4. **Implement changes in batches**: Group changes logically (by section, by type, or by proximity) and implement them together in a single script. This approach:
   - Makes debugging easier (smaller batch = easier to isolate errors)
   - Allows incremental progress
   - Maintains efficiency (batch size of 3-10 changes works well)

   **Suggested batch groupings:**
   - By document section (e.g., "Section 3 changes", "Definitions", "Termination clause")
   - By change type (e.g., "Date changes", "Party name updates", "Legal term replacements")
   - By proximity (e.g., "Changes on pages 1-3", "Changes in first half of document")

   For each batch of related changes:

   **a. Map text to XML**: Grep for text in `word/document.xml` to verify how text is split across `<w:r>` elements.

   **b. Create and run script**: Use `get_node` to find nodes, implement changes, then `doc.save()`. See **"Document Library"** section in ooxml.md for patterns.

   **Note**: Always grep `word/document.xml` immediately before writing a script to get current line numbers and verify text content. Line numbers change after each script run.

5. **Pack the document**: After all batches are complete, zip the edited directory back into
   a `.docx` with `jszip` (`python ooxml/scripts/pack.py` cannot run here — see Dependencies).

6. **Final verification**: Do a comprehensive check of the complete document:
   - Read the final document's `word/document.xml` back with `jszip` (see "Text
     extraction") — `pandoc` is unavailable here, so verify against the XML.
   - Verify ALL changes were applied correctly by searching that text for the
     original and replacement phrases:
     - The original phrase should NOT be found
     - The replacement phrase SHOULD be found
   - Check that no unintended changes were introduced


## Validating the output

Every .docx you produce - newly created or edited - must parse before you report it as
finished. This is what catches hand-editing mistakes (invalid element names, unclosed tags)
that otherwise produce a file Word cannot open:

```bash
python -c "import sys,zipfile,xml.dom.minidom as m;z=zipfile.ZipFile(sys.argv[1]);[m.parse(z.open(n)) for n in z.namelist() if n.endswith('.xml')];print('OK')" output.docx
```

Replace `output.docx` with the real path. The command prints `OK` when every XML part in
the package is well-formed; anything else is a parse error naming the offending part - fix
the source and re-generate.

A document that fails this check is not a deliverable. Never report a .docx as ready, and
never describe its contents as finished, when this check has not passed.

## Converting Documents to Images

**Not available here.** Both tools used below (`soffice`, `pdftoppm`) are absent from this
environment and cannot be installed, so this conversion path is a dead end — do not spend
turns probing for it. To verify a document you generated, read its OOXML back with
`jszip` (see Dependencies) and check the text, or inspect the file size and structure.

The steps below are kept for environments that do bundle LibreOffice and Poppler:

To visually analyze Word documents, convert them to images using a two-step process:

1. **Convert DOCX to PDF**:
   ```bash
   soffice --headless --convert-to pdf document.docx
   ```

2. **Convert PDF pages to JPEG images**:
   ```bash
   pdftoppm -jpeg -r 150 document.pdf page
   ```
   This creates files like `page-1.jpg`, `page-2.jpg`, etc.

Options:
- `-r 150`: Sets resolution to 150 DPI (adjust for quality/size balance)
- `-jpeg`: Output JPEG format (use `-png` for PNG if preferred)
- `-f N`: First page to convert (e.g., `-f 2` starts from page 2)
- `-l N`: Last page to convert (e.g., `-l 5` stops at page 5)
- `page`: Prefix for output files

Example for specific range:
```bash
pdftoppm -jpeg -r 150 -f 2 -l 5 document.pdf page  # Converts only pages 2-5
```

## Code Style Guidelines
**IMPORTANT**: When generating code for DOCX operations:
- Write concise code
- Avoid verbose variable names and redundant operations
- Avoid unnecessary print statements

## Dependencies

This environment already ships the runtime these skills need. **Never try to install
anything** — customer machines are frequently offline, and package managers such as
`apt-get`, `pip install` and `npm install -g` are not available.

Available:

- **docx** (npm): bundled at `$SKILLS_ROOT/docx/node_modules` and exposed to `node` via
  `NODE_PATH`. Write a `.js` file and run it with `node your-script.js`, requiring it
  normally — `const { Document, Packer, Paragraph } = require('docx')`.
- **jszip**: ships alongside `docx` through its own dependencies. Use it to read an
  existing `.docx` by unzipping `word/document.xml`.

Not available, and **not installable here**:

- **`ooxml/scripts/*.py`** — these scripts (`unpack.py`, `pack.py`, `validate.py`) import
  `defusedxml`, which is not bundled, and no `pip install` is possible. Unpack and repack a
  `.docx` with `jszip` instead: load the file, edit `word/document.xml`, then write the
  entries back out as a zip.
- **pandoc** — there is no text/markdown extraction path. Unzip the OOXML and parse
  `word/document.xml` instead.
- **LibreOffice / soffice** — no DOCX→PDF conversion. When a PDF is required, generate it
  directly with the `pdf` skill (`pdf-lib`) rather than converting a `.docx`.
- **Poppler (`pdftoppm`)** — no PDF→image rendering, so any self-check that needs a
  rendered image cannot run here; verify the document another way.
