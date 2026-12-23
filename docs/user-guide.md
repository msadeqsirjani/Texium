# Texium user guide

[Back to the README](../README.md)

[Implementation checklist](implementation-checklist.md)

Texium is a Rust-based LaTeX toolchain with a local CLI, reusable compilation
library, project package management, and portable TeX Live runtimes.

## Build and run

Build with Rust 1.89 or newer and a C toolchain or liblzma development
package. The portable installer uses `curl`, `tar`, and Perl on the host.
TeX Live supplies the engines, fonts, formats, BibTeX and `latexmk`.
The latter also needs Perl at build time on Unix.

```sh
cargo install --path crates/texium --locked
texium init paper
cd paper
texium runtime install
texium doctor
texium build
texium watch --engine lualatex
```

To use a system toolchain instead, skip `texium runtime install`. Make
`latexmk` and at least one of pdfLaTeX, XeLaTeX, or LuaLaTeX available on
`PATH`. Existing projects select the system toolchain until a runtime is pinned.

With no source argument, the CLI looks for `main.tex` in the current directory.
It runs `latexmk` from the entry point's parent directory, so relative document
inputs resolve from there. Successful builds produce PDFs, logs, and SyncTeX
data under `.texium/build/<engine>/` in that directory. Watch mode keeps updating
the PDF as source dependencies change. Press Ctrl+C to stop. Each output
directory permits one active Texium build or watch session.

Set `engine = "xelatex"` in the `Texium.toml` beside the entry point to
choose a default for build and watch. Valid engines are `pdflatex` (the
default), `xelatex`, and `lualatex`. The `--engine` flag takes precedence.

Use `texium build --locked` or `texium watch --locked` to require an existing
`Texium.toml` and matching `Texium.lock`. This disables automatic package
additions even when `auto_install = true`. Run `texium update` to create or
refresh the lock before building. Use `TEXIUM_OFFLINE=1` to disable downloads.

Texium uses `latexmk` for references, bibliography generation, and dependency
tracking. It ignores automatic `latexmk` configuration scripts and disables
engine shell escape. Use trusted documents and runtime sources.

## Local web editor

Run `texium serve` in a trusted folder and open the private URL printed in
the terminal. Each session uses a random port on 127.0.0.1 and a new access
key. Keep the URL private. Stop the server with Ctrl+C.

### Projects and ZIP files

Texium opens the project dashboard. Click a title to open the editor.
Click the Texium logo to return. Search by title, owner
or tag. Hover over a row or use Tab to reach its actions, including copy,
star, ZIP download and PDF compilation. Select one project and open **More** to
rename it. Select several projects or Shift-click a range to tag, archive, move
to Trash or download together.
Open the tag menu above the list to search and change several tags. A dash
means some of the selected projects have that tag. Click it once to tag all,
again to remove it from all, or a third time to keep the original assignments.
Choose **Apply** to save the changes or press Escape to discard them.
Bulk downloads contain one ZIP per project and support up to 100 projects
and 32 MiB of archives.
Use **Restore** under **Archived projects** or **Trash** to
return them to **All projects**. These actions leave project files in place.
On a multi-user server, project owners can choose **Delete permanently** in
Trash and confirm the selected project names. This removes the project, its
history, discussions, Git data and sharing access for everyone, and releases
its storage quota. A collaborator can use **Leave** from their Trash. An
active build must finish or be cancelled before the owner deletes the project.
Texium stores the organization settings in each project's `.texium/dashboard.json`.
Create colored tags with **+** beside **Project tags**. Select the pencil
beside a tag to rename, recolor or remove it. The workspace stores the tag
list and display name in `.texium/library.json`. **Library** opens the
bibliography files in active projects. **Shared with you** lists imported
ZIPs for which you entered an owner in **Shared by**. These are local copies.

Open **New project** and choose **Blank project**, **Research article** or **Report** to start a
project. Texium creates a folder under `Texium Projects/` in the directory
where you ran the server. Run the server from that same directory to see
those projects again. The dashboard lists the starting project and direct
subfolders of `Texium Projects/` that contain `main.tex`. **Last modified**
uses the latest modification time among the project's sources and assets.

Use **Share → Download project ZIP** to save the indexed sources, folders
and assets. Build output, settings, history, package manifests and lockfiles
are excluded. Keep a separate copy of those files for reproducible builds.

To comment, select text and choose **Add comment** below the selection, or
use **Insert → Comment** or **Ctrl/⌘ + Alt + M**. Without a selection, the
comment applies to the cursor line. The **Review** panel opens beside the
source. Type the comment and press Enter or choose **Comment**. Shift+Enter
adds a new line. Each thread sits beside its quoted text and moves with it
while you edit and scroll. Commented text is highlighted in yellow.

Use **Reply…** under a thread to answer it. The check mark resolves a thread.
The ⋮ menu edits or deletes a message. Deleting the first message deletes
the whole thread after confirmation. **Overview** lists the open threads of
every file. Select a file and line there to jump to the quote. The inbox
button in the panel header lists resolved threads, where you can reopen or
delete them. Select the review icon in the left rail to open or close the
panel. When the panel is closed, small markers beside commented lines open
it again. Threads follow the selected text as people edit the source together.
Edits inside the selection update its range and quoted text. When the entire
selection is deleted, the discussion remains in **Overview** and shows
**Quoted text removed**.

Comments and replies are stored in `.texium/comments.json`. They use your
dashboard profile name.

The mode switcher at the right of the breadcrumb row chooses how edits apply.
**Editing** changes the document directly. **Reviewing** records your edits
as suggestions: added text is highlighted and deleted text stays visible,
struck through. Each suggestion appears in the Review panel beside its line.
Select the check mark to accept it or the cross to reject it, which removes
the added text or restores the deleted text. **Viewing** makes the editor
read-only. Texium remembers the mode for each project in this browser.
Suggestions are stored in `.texium/changes.json` with the text they cover.
The server keeps their ranges synchronized through live edits, so all
collaborators see the same suggestions and authors. If the file changes
outside the editor and a suggestion's text can no longer be found, Texium
drops that suggestion.

**Share → Download review ZIP** includes all discussions, including resolved
threads. **Share via device** uses the system share sheet where supported.
Import the ZIP through **New project → Upload project ZIP**. This creates an
independent copy. Changes do not sync between copies. Keep the private
server URL to yourself.

Choose light, dark or system mode on the dashboard or in **Settings → Appearance**.
Texium saves the choice in `.texium/theme` and updates open tabs on the same origin. The PDF
page retains its print colors.

Use **Copy project** on a dashboard row to duplicate its saved sources and
assets. Copies start with fresh settings and history, and automatic compilation
is off until you enable it.

**New project → Upload project ZIP** creates a new project and leaves automatic compilation off.
Use trusted archives with `main.tex` at the root. Only the source and asset
formats listed below are supported. The limits are 1,000 entries, 2 MiB per
file and 32 MiB each for the archive and the total extracted data. Hidden
paths, symbolic links and paths outside the project are rejected.

### Editing and compilation

Edits save automatically two seconds after you start typing. If a file stays
unsaved for 15 seconds, a warning names it. Ctrl+Enter or ⌘Enter (also Ctrl+S or ⌘S) saves changes and compiles
with the project default or the engine selected in the toolbar. Compilation
uses the same local settings as `texium build`, including any opt-in
automatic package installation. The editor compiles on open by default. The last successful PDF
remains visible after a failed or cancelled build. When error logs open automatically,
they appear alongside the previous preview. Click a diagnostic's file and line
to jump to the corresponding source, including files in subdirectories.
During compilation, click
**Stop** to interrupt LaTeX. An ongoing package operation finishes first.
On a shared server, a build can wait for a free slot. The editor displays its queued state, and Stop cancels a queued build immediately.
The next compile forces a fresh LaTeX pass. Use the page and zoom controls to
navigate, or download the PDF. Share saves a copy of the PDF or current source.

To find a source line in the PDF, select the right arrow between the editor and
the preview, choose **View → Show in PDF**, or press Ctrl+Alt+J (⌘+Option+J on
macOS). A green marker briefly highlights the corresponding location.
The left arrow opens the source of the first line of text in view. Double-click
text in the PDF to open the nearest source line, including lines in included
files. These jumps use the `synctex` command on PATH.
Compile after editing and close the comparison before jumping.

Use Ctrl+K or ⌘K to jump to a file, section, label or bibliography key.
Use the arrows beside line numbers to fold LaTeX sections and environments.
Click a folded marker to expand it. Matching brackets are highlighted at
the cursor. **Settings → Editor** lets you disable folding or enable automatic
bracket pairing. Pairing starts off.
The file outline below the file tree lists headings and Beamer frames. Use the
arrow beside a heading to collapse it. Double-click a heading to show it in the
PDF as well. The editor shows a breadcrumb path above the source. Choose **View → Show
editor tabs** to show a tab for each open file. Use the × button or
middle-click to close a tab. Reopening a tab in
the same session retains its undo history. The last tab stays open. Turn on
**Auto compile** in the menu beside **Recompile** to compile
after a typing pause (1.2 seconds by default). The settings gear opens
project preferences for editing, builds and preview. Changes persist in
`.texium/editor.json`. Open the project title menu and choose **Project info**
for file and runtime details. The arrow beside **Recompile** opens automatic
compilation, the compile mode and error handling. Stripes on **Recompile** mean
that the PDF does not include your latest edits.

The file tree shows a ⋮ menu on the selected item. You can also right-click an
item to rename, move or delete it. Formatting buttons that do not fit move into
the **…** button at the end of the toolbar.

**Settings → Compiler** selects the **Main document** from the `.tex` files
at the project root. Builds, word counts and conversions use it. The project
must still contain `main.tex`. **Compile mode → Fast (draft)** passes the
`draft` option to `graphicx`, so LaTeX draws boxes in place of images. Turn
off **Stop on first error** to see the PDF that LaTeX produces despite
errors. The PDF may then be incomplete. The arrow beside **Recompile** also offers **Recompile from
scratch**. The logs pane has **Clear cached files** and **Other logs and
files**, which downloads a log, auxiliary file or PDF from `.texium/build`. Clearing
removes that folder for all engines and is refused during a build.

Compiler errors that name a project file and line appear as red markers in
the editor gutter until the next build. **Code check** marks unclosed or
mismatched environments, unmatched braces and unclosed math while you type.
Environments named `code`, environments whose names end in `code`,
`example`, `listing` or `verbatim` after a prefix, such as `ltxexample`,
and environments declared with `\DefineVerbatimEnvironment` or
`\lstnewenvironment` are skipped. Code check ignores definitions such as
`\newcommand` and text between `\iffalse` and `\fi`. Turn it off in
**Settings → Editor** if a macro package produces false reports.
The same pane offers browser spell checking for several languages and Vim or
Emacs keybindings. Spell checking uses the browser's dictionaries and flags
LaTeX commands as words. **Settings → Appearance** sets the theme, an editor
font size from 10 to 24 pixels (12 by default), the Monaco or Lucida font
family and a compact, normal or wide line height. Earlier font sizes and line
spacings that are not in these lists return to the defaults.

Use the **File**, **Edit**, **Insert**, **View**, **Format** and **Help**
menus across the top. On a phone, open **…** to reach the same menus.
Hover or click a row with a right arrow to open its submenu. Use the arrow
keys to move between commands and Escape to go back one level. Press
Ctrl+Shift+P or ⌘+Shift+P to search the command palette.

- **File → Word count** uses TeXcount. **File → Download** offers the
  source ZIP, last compiled PDF, current file, Word, Markdown and HTML.
  Conversions use Pandoc and may omit images or custom formatting.
  Multi-file conversions use `latexpand` to expand included sources.
  Word count, project copies and conversions save pending edits first.
- **File → Submit** prepares downloads for manual submission through a
  publisher’s website. The project title menu also lets you make a copy
  or rename the project in Texium while keeping its folder name.
- **Insert → Math** offers inline and display math. **Insert → Figure**
  accepts an upload, a project file, a copy from another active project
  or a direct HTTPS URL. URL import contacts the chosen site without
  credentials and requires a server that permits cross-origin access.
  **Insert → LaTeX comment** adds a percent-prefixed comment above the selected line.
- **View** controls the layout, tabs, breadcrumbs and equation previews
  on hover in Code Editor. Choose **PDF zoom** for page sizing or
  **Presentation mode** for full-screen slides. Press Escape to exit.

Type a backslash and two letters for command suggestions. Inside braces,
Texium suggests environments, labels, citation keys and paths for supported
commands such as `\begin`, `\ref`, `\cite`, `\input` and `\includegraphics`.
Use the arrow keys to choose a match, Tab or Enter to insert it, and Escape
to dismiss the list. **Edit → Show suggestions** or Ctrl+Space opens it
manually. Turn off **Automatic suggestions** in the Editor settings to use
only manual completion. Suggestions and Quick Jump include unsaved edits.
Reload to refresh indexed files changed outside the editor.

Use Ctrl+F or ⌘F for the active file, or add Shift to search all indexed
sources. The sidebar lists up to 500 matches, including unsaved edits.
Replace one match or use **All in file** for every match in the active file.

Select the logs button beside **Recompile** to replace the preview with the
logs pane. A red badge counts errors and an orange badge counts warnings. A
failed build opens the pane and the next successful build closes it again.
Use **All logs**, **Errors**, **Warnings** and **Info** to filter entries,
and **Raw logs** to read the full log of the latest build. Download the log (up to 2 MiB) with the download button.
When LaTeX reports a project file and line number, select the file link on
the entry to jump there.

Open **File → Version history** or click the clock in the header to review
the project history. The list on the right shows the saves of every file,
newest first. The file tree on the left marks the file that the selected
version edited. Select another file to see it as it was at that moment, or
use the file menu on a small screen. Each changed save keeps the previous
source in `.texium/history`. Automatic saves within five minutes form one
version, unless you label it or another program changes the file. The last 200 versions per project-relative path
survive server restarts. Renaming a source leaves its history at the old path.
History stays on disk after deletion and is visible again if you reuse the path.

Each entry on the right is a file as a save left it. The document shows
that version in full. Text the save added is highlighted in green and text
it removed is struck through in red. Use the arrows at the bottom to move
between changes. **Oldest kept version** is a file before its oldest
recorded save. Use the ⋮ menu on an entry to label, download or restore that
version, and **Labels** to list labelled versions. To compare two versions,
select one and use the compare icon on another. Labels follow the same
200-version retention limit. **Restore this version** saves the restored text
as a new version, and you can undo it in the editor. Select **Back to editor** or press
Escape to return.

After two successful builds, open the menu beside **Recompile** and select
**Compare with previous PDF** to review the previous and
current PDFs. The overlay shows removed ink in rose and added ink in teal.
Use Before and After to read overlapping text. The changed-pages button
cycles through pages with visible differences at the comparison resolution.
The browser keeps the two most recent successful PDFs for this session.

In **File tree**, use the file, folder or upload buttons to create a source
file or folder, or upload a file up to 2 MiB. A narrow sidebar groups these
actions under **+**. The editor opens UTF-8 `.tex`, `.bib`, `.sty` and `.cls`
files. PNG, JPG, JPEG, GIF, SVG, EPS, PDF and CSV assets appear in the tree.
Select an image, PDF or CSV file to preview or download it.
Use **…** beside an item to move, rename or delete it. Enter a path relative
to the project root to move an item. You can also drag an item onto a folder,
or onto empty space in the tree to move it to the root. Drop files from your
computer onto the tree or a folder to upload them. Update LaTeX references manually.
Texium protects `main.tex` and only deletes empty folders. Reload after changing the file tree outside the editor.

The **Normal text** menu formats a selected phrase or the current line as a
heading. Choose **Normal text** again to remove a heading command.
Visual Editor displays nested single-line headings, bold, italic, emphasis,
underline and monospace commands inline. In simple itemize and enumerate
environments, Visual Editor shows list markers. Press Enter to continue an
item or Enter again on an empty final item to leave the list. Other commands
retain their LaTeX syntax. Select a formatted phrase and choose its style
again to remove it.

Choose **Insert → Equation** to start with a blank expression or the
selected text. Enter the expression without delimiters, choose **Inline**
or **Display**, then press Ctrl+Enter or ⌘+Enter to apply it. Click a
formula in Visual Editor to edit it. Edits preserve the original delimiters
unless you switch modes.

The local KaTeX preview handles common single-line expressions and display
math with opening and closing delimiters on separate lines. Unsupported
expressions stay visible as source. Use **Recompile** to check the PDF
with your project's TeX packages and macros.

Use **Format** or the toolbar’s list button to turn selected lines into a
bulleted or numbered list. Reapply the same list style to the selected
environment to unwrap it. The table button in the toolbar inserts a table of up to 10 rows and 10
columns. **Insert → Table** inserts a 3×3 table.

Visual Editor shows every `tabular` as a table. Double-click a cell, or select it
and press Enter, to edit its LaTeX. Press Tab or an arrow key to move between
cells, and hold Shift to select several. The toolbar above a selected table sets
the caption, borders, alignment and column width. It also merges cells and
inserts or deletes rows and columns. Select a row or column with the handles at
its edge. Copy and paste work with spreadsheet cells. A fixed column width needs
`\usepackage{array}`, and the Booktabs style needs `\usepackage{booktabs}`.
A table that the editor cannot show stays as source with a notice above it.

**Insert → Figure** uses a PNG, JPEG or PDF from the file tree and requires
`\usepackage{graphicx}` in the preamble. Click a Texium-generated figure
in Visual Editor to change its file, width or caption. If a file is missing,
choose another project image or upload the missing file. Local previews
support files up to 2 MiB and show the first page of a PDF. Use Code Editor
for custom figure layouts. Inserting a figure replaces any selection.
Captions accept plain text.

If a save detects an external change, Texium stops saving that file and keeps the version on disk.
Copy your edits before reloading and merge them with the file on disk.
The server runs with your local account's permissions. Use trusted documents
only and keep the listener private. It has no compilation sandbox or remote
user management.

### Git and GitHub in the local workspace

Install Git on your PATH. From **New project**, choose **Import from Git /
GitHub** and enter an HTTPS repository URL or an absolute path to a local Git
repository. The repository must contain `main.tex` at its root. Texium clones
it into `Texium Projects/`, keeps its history and tracking branch, and opens
it in the editor. Existing Git projects whose repository root is the project
folder also have the Git menu. Choose repositories you trust.

Under **File → Git**, use **Git status** to see the working tree, current branch
and its cached upstream status. **Commit changes** saves live edits, stages the
listed project changes and creates a commit with your message and Git identity.
**Push commits** sends the current branch to its configured upstream.
Texium's private `.texium` files and nested workspace projects are excluded
from staging.

**Pull from remote** saves accepted editor changes and requires a clean working
tree before fetching and merging. Commit local changes first. If Git encounters
a conflict, the merge stays in progress and the editor lists the conflicting
files. Resolve the markers in the files and stage the resolutions with Git,
then use **Commit changes** to finish the merge. Pulls refresh the file tree and
open editors. If another tab has unsent text in a removed file, it offers a
download of that text.

HTTPS remotes use the local account's configured Git credential helper. Set up
your Git identity and a repository-scoped credential using your regular Git
workflow. Repository URLs with embedded credentials are refused.

### GitHub on a multi-user server

From the server dashboard, choose **Import from Git / GitHub** and use a URL of
the form `https://github.com/OWNER/REPOSITORY.git`. Public repositories can be
imported without credentials. For private repositories, create a fine-grained
personal access token in [GitHub settings](https://github.com/settings/personal-access-tokens/new),
select that repository and grant Contents read access. For pushes, grant
Contents read and write access. Enter the token when importing, pulling or
pushing. Texium passes it to a temporary Git credential helper scoped to that
repository for the duration of the operation. Tokens are never saved in the
project's Git configuration or account database.

Only the project Owner can use the Git menu on the server. Commits use the
Owner's Texium account name and email, which become part of the repository's
commit history. Collaborators can continue editing according to their project
roles. When a merge stops with conflicts, edit the conflicting files, choose
**Stage resolved conflicts** in the Git menu, then commit the merge.

The server keeps the Git object database under its `git/` data directory,
separate from the editable files in `projects/`. Include both when backing up
or restoring server data. GitHub URLs must use HTTPS without embedded credentials,
redirects, or alternate hosts.

## Server with accounts

Texium runs in two ways:

- `texium serve` opens the projects of one folder for one person on this computer.
- `texium server` is a web app for several people. Each person signs in and has
  their own projects, which the server stores in its data folder.

Owners share a project with **Share** in the editor, as in Overleaf:

- **Invite** people by email as Editor, Reviewer or Viewer. With SMTP
  configured, Texium emails the invitation. Otherwise, copy the invite link
  and send it yourself. An invite works once, for 30 days. It also waits on
  the invited person's project list.
- **Link sharing** gives one link that lets people edit and one that lets them
  view. Anyone with an account who opens a link joins the project. Turning link
  sharing off stops the links and removes access for those who joined by link.
  People who view through a link see neither comments nor history.
- Change a member's role, remove them, or make them the owner. The previous
  owner stays as an Editor. Members leave a project from the trash on their
  project list.

Editors change files and compiler settings and can accept or reject suggestions.
Reviewers read, comment and edit source in Reviewing mode, where every edit
becomes a suggestion. They cannot accept or reject suggestions.
Viewers read, compile and download. The server checks the role on every
request and again before delivering project data. Removing a member or turning
off link sharing revokes their pending live updates and downloads, and cancels
any build they started in that project. An ended account session also loses
access to an outstanding project response.

Several people can edit one file at the same time, and each sees the others'
edits within a second, with their cursor and name. Circles in the header show
who else has the project open; choose one to go to where that person is. The
server keeps the text and writes it to the file two seconds after the first
unsaved edit. "Saved" in the editor means that the server has your edits. New
files, shared settings, comments, renames and role changes reach every open
editor without a reload. If the connection drops, the editor keeps your edits,
shows "Lost Connection", and sends them when it is back. Comments, suggestions
and history versions show who wrote them, and only authors change their own
comments. Two tabs of `texium serve` also edit live.

To run a server for a group, follow the [deployment guide](deployment.md).

```sh
texium server start --data /path/to/server-data
```

The first start prints a link for creating the administrator account. The data
folder must be new or empty. Run these commands on the same computer, also while
the server runs:

```sh
texium server add-user ada@example.org --name "Ada Lovelace" --data /path/to/server-data
texium server reset-password ada@example.org --data /path/to/server-data
```

Each prints a link to send to that person. A link works once: 24 hours for
setup, 7 days for activation and 1 hour for a reset. With an SMTP server, the
server also emails activation, reset, invite and confirmation links. See
[Email](deployment.md#email).
Sessions end after five days without a visit.

Administrators can also add, suspend and restore users, make new links, set
storage limits, and choose who may sign up on the **Manage users** page
(`/admin`). Sign-up is closed at first. It can use a sign-up link that the
administrator shares, or be open to everyone where builds run in a sandbox. A person who owns projects cannot be deleted.
Suspend the account instead.

To copy projects that you made with `texium serve`, give the folder and the owner.
Texium copies the project in that folder and those in its `Texium Projects`
folder, with their history. The originals stay as they are:

```sh
texium server import ~/papers --owner ada@example.org --data /path/to/server-data
```

The server listens on `127.0.0.1:8040`. To reach it from other computers, put a
proxy with HTTPS in front of it and pass its address:

```sh
texium server start --data /path/to/server-data --url https://tex.example.org
```

The proxy must keep the `Host` header and add the visitor's address to
`X-Forwarded-For`.

LaTeX documents can read files on the machine that compiles them. The server
runs builds in a sandbox that shows them only their own project: bubblewrap on
Linux, the system sandbox on macOS. Without one, the server refuses other
computers unless you pass `--trust-users`. See the
[deployment guide](deployment.md#build-sandbox).

`texium.db` in the data folder holds the accounts and the list of projects.
The project files are in `projects/`. It stores passwords as Argon2id
hashes, and sessions and links as SHA-256 hashes. Stop the server before you copy
the folder for a backup.

## Portable runtime

Run `texium runtime install` beside the main document. Texium downloads the
official installer from the MIT CTAN mirror over HTTPS, checks its SHA-512
digest against the mirror's checksum, and runs a portable TeX Live Basic
installation in a staging directory. It adds XeTeX, latexmk, fontspec, xcolor
and mathtools, then selects the finished tree under `.texium/runtimes/`.

To migrate a trusted, self-contained TeX Live installation, run
`texium migrate --from texlive`. Texium copies the entire tree reported by
`kpsewhich -var-value=TEXMFROOT` into the project and pins the copy. Set
`TEXIUM_TEXLIVE_ROOT` to select a different source. Allow enough disk space
for a full copy. The source stays unchanged. Migration requires one platform,
the three engines and their formats, latexmk, BibTeX, kpsewhich, fonts and the
TeX Live database. For a split system installation use the system toolchain
or `texium runtime install`. A different existing pin requires an explicit
`texium runtime upgrade DIRECTORY`.

Commit `Texium.runtime.lock` alongside the document. Its SHA-256 digest covers
the platform-specific tree, including generated formats, fonts, executable
contents and link targets. Run `texium runtime verify` to rehash the tree.
An existing pin requires its exact runtime. Repeating the install command
verifies an installed pin. A missing runtime requires the matching export.

To take the build environment offline, run `texium export ../paper-kit`.
It creates a new directory containing the CLI, runtime, project manifest,
lockfiles and verified packages. By default the directory is named
`texium-export`. Move the complete directory, including the hidden
`.texium` tree, to a compatible machine. Preserve symbolic links and
executable permissions. Copy your document sources into the directory
and run `TEXIUM_OFFLINE=1 ./texium build` there.

To transfer just the TeX Live runtime, export to a new directory and
import from the receiving project.

```sh
texium runtime export ../paper-runtime
# In the receiving project with its copy of Texium.runtime.lock
texium runtime import ../paper-runtime
texium runtime verify
texium doctor
```

Run `texium runtime upgrade` for a fresh installation or pass a local
runtime directory to upgrade offline. Use `texium runtime rollback` to
verify and switch to the previous local snapshot. Exports include only
the active tree. To repair a damaged tree, import a matching clean export.
Texium preserves the damaged copy under `.texium/runtimes/damaged-*/`.

Builds and watch sessions use the runtime selected
at startup. Mutable font caches live in `.texium/runtime-cache/`.
The distribution includes Latin Modern and Computer Modern. Documents
requesting other system fonts need those fonts on the receiving machine.

## Project packages

Run package commands beside the main document. For example, install the TeX Live package named `mathtools`.

```sh
texium add mathtools
texium tree
texium build
```

Add `\usepackage{mathtools}` to the preamble to use it. The first `add`
creates `Texium.toml` with `packages = ["mathtools"]`. Commit it alongside
`Texium.lock`, which records exact revisions, dependencies, and SHA-256
checksums. The tree shows transitive requirements such as `amsmath` and
marks repeated entries with `(*)`.

- `texium add PACKAGE` preserves existing pins and resolves new requirements.
- `texium sync` verifies cached files and restores missing packages from the
  shared cache or matching repository revisions. If a checksum fails, move the affected cache directory
  outside `.texium/packages` and run sync again.
- `texium update` resolves the current manifest against the selected repository.
  Use it after editing the package list or upgrading TeX Live.

The selected runtime supplies the local repository. With a system toolchain,
Texium locates the installed tree through `kpsewhich`. Set
`TEXIUM_TEXLIVE_ROOT` to select a tree containing `tlpkg/texlive.tlpdb` and
`texmf-dist`. Texium caches LaTeX and generic inputs, engine-specific inputs,
plain TeX files, BibTeX databases and styles, MakeIndex styles, and font
files from the tfm, type1, opentype, truetype, vf, enc, afm and cmap trees
under `.texium/packages/<checksum>`. Run `texium update` to
include these resources in older pins.

LuaLaTeX looks in `tex/lualatex` and `tex/luatex` and exposes Lua modules
through `LUAINPUTS`, including the `lua-alt-getopt` and `lua-tinyyaml`
libraries and `lua-uca`. Texium exposes glyph lists through `TEXFONTMAPS`
and XeTeX font mappings through `MISCFONTS`.
XeLaTeX looks in `tex/xelatex` and `tex/xetex`.
Engine-specific directories take precedence over shared inputs.
The same selection applies to direct engine aliases. Generic commands
such as `kpsewhich` can search all four directories.

Texium indexes supported input files in TeX Live `Package` and `TLCore`
records, including KOMA-Script. The input cache excludes executable tools.
Dependencies come from the TeX Live database. Project sources take precedence, followed by
cached inputs and the usual TeX search path. The selected toolchain still provides
engines, font maps, formats and fallback resources. Build and watch verify packages
at startup. Restart watch after changing package requirements.

### Platform-specific dependencies

When a package depends on its own `.ARCH` component, Texium looks up
the corresponding binary record in the active TeX Live installation.
For example, `texium add epstopdf-pkg` can resolve the `epstopdf` tools
already present in that installation. Use `texium tree` to see the selected
platform and binary revision. Texium keeps these tools in the runtime.
It never installs them from a package mirror or copies them into the shared
package cache.

For system installations, put the TeX Live `bin/<platform>` directory
containing `kpsewhich` on PATH. The selected tools must resolve there.
A pinned portable runtime takes precedence. `TEXIUM_TEXLIVE_ROOT` selects
a package source only. If a tool is missing, install it in the toolchain
or select a runtime that supplies it.

Input-only locks use version 1. Native dependencies require version 2.
Projects using installed collections require version 3.
Sync and build check the platform and SHA-256 digests of the listed tool
files. Run `texium update` after intentionally changing tools or platforms.
This check covers the files in the binary record. External interpreters,
libraries and supporting programs may still be required. Shell escape
remains disabled for managed builds.

### Installed collections

A document class such as `yb-book` can depend on whole TeX Live collections.
Texium resolves these requirements against the active installation, including
when the package source is an HTTPS mirror. The collections must already be
installed. Use `texium tree` to see the number of installed records for each
collection. The lock records the platform, nested collections, component
revisions and platform-specific binary revisions.

Collection files stay in the distribution. Sync checks membership and
revisions in the installed database. It does not hash every collection file.
Use `texium runtime verify` to check an entire pinned portable tree.
A missing component or a changed revision stops sync. After an intentional
distribution update, run `texium update` to refresh the pins.
Projects with `isolated = true` cannot rely on distribution collections.

### Automatic installation

Set `auto_install = true` in a trusted project's `Texium.toml` to let
`texium build` initialize a missing package lock and retry when LaTeX
reports a missing `.sty` or `.cls` file. Texium looks up the exact filename
in the selected repository, adds its unique owner to the manifest and
preserves existing pins. A build can add up to 16 packages directly.
Review the manifest and lockfile changes before committing. Installed
packages remain pinned even if a later compile step fails.

Automatic installation defaults to off. Ambiguous matches require
`texium add PACKAGE`. Watch and legacy commands use the existing lock.
Run a one-shot build before starting watch to resolve missing inputs.

### HTTPS repositories and offline builds

To use a TeX Live network mirror, put its HTTPS root in `Texium.toml`.

```toml
repository = "https://mirrors.mit.edu/CTAN/systems/texlive/tlnet"
packages = ["mathtools"]
```

Run `texium update` when switching sources. Texium trusts the selected
mirror's HTTPS index and verifies each package archive against its SHA-512
checksum. It extracts only supported files listed in the package index. The lockfile
records the source and SHA-256 hashes of installed contents. A rolling
mirror can retire revisions. Keep a copy of the cache for long-lived projects.

Texium copies verified packages between projects through a shared store.
Set `TEXIUM_CACHE_DIR` to an absolute directory to choose its location.
The default is `texium/packages` under `XDG_CACHE_HOME`, `LOCALAPPDATA`, or
`~/.cache`, in that order. Projects can operate with just their local cache
when the default shared directory cannot be created.

With `Texium.toml` and `Texium.lock` in a second project, run
`TEXIUM_OFFLINE=1 texium sync` to restore from cache. Setting
`TEXIUM_OFFLINE` disables Texium's network downloads. Unset it to download
missing packages again.

### Isolated package lookup

Set `isolated = true` to restrict `TEXINPUTS` to project files and locked
package directories. Include the base classes and drivers your document uses.
For example, this manifest builds an article with pdfLaTeX on TeX Live 2025.

```toml
isolated = true
packages = ["latex", "l3backend", "amsmath"]
```

Run `texium update` and then `texium build`. The TeX Live database can omit
implicit requirements. Add missing packages explicitly. The selected
runtime supplies formats, fonts, and bibliography tools. Documents have
the filesystem permissions of the current user.

### Legacy commands

From the directory containing the manifest, prefix an existing command with
`texium`. Supported commands are `pdflatex`, `xelatex`, `lualatex`,
`latex`, `tex`, `pdftex`, `xetex`, `luatex`, `latexmk`, `bibtex`, `biber`, `makeindex`
and `kpsewhich`.

```sh
texium kpsewhich amsmath.sty
texium pdflatex -halt-on-error main.tex
```

With the corresponding formats installed, direct commands also support
`ptex`, `eptex`, `uptex`, `euptex`, `platex`, `uplatex` and the `-dev` variants
of latex, pdflatex, xelatex, lualatex, platex and uplatex. Development
files take precedence only for those development formats. For example,
`texium kpsewhich --progname=platex pxrubrica.sty` searches pLaTeX inputs.
Managed build and watch keep their three stable engine choices.

These commands pass arguments through and use the underlying tool's output
locations and configuration. On Unix, existing scripts can also use a
dedicated directory of symlinks to the installed Texium executable.

```sh
mkdir -p .texium/bin
ln -s "$(command -v texium)" .texium/bin/pdflatex
PATH="$PWD/.texium/bin:$PATH" pdflatex -halt-on-error main.tex
```

## Development

The `texium` binary parses arguments and reports results. The `texium-core`
library exposes `init`, `Toolchain::detect`, and `Build`. It resolves source
paths, holds the output lock during compilation, and reports typed errors.
The `latexmk` module owns driver flags for each engine and build mode.

Run the Rust checks without a TeX installation.

```sh
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
```

The React dashboard and CodeMirror 6 editor live in `web/`, built with Vite.
Cargo embeds the production build from `crates/texium/src/web/dist`, so a
normal Rust build and the running editor work without Node.js. A build script
turns that folder into a fixed list of served files.

The front end is organised by feature under `web/src`: `ui` for shared
dialogs, menus and icons, `page` for the editor layout and settings,
`dashboard` for the project list, `editor` for the
CodeMirror source editor, code check and tracked changes, `files`, `history`
and `review` for their panels, `controller` for the modules that wire the
editor page, and `styles` for one stylesheet per area. Browser tests live in
`web/tests`, and build scripts in `web/scripts`. On the Rust side,
`crates/texium/src/web` keeps one module per API area.

For front-end work, run the dev server. It starts `texium serve` in the given
project folder, then a Vite server on `http://127.0.0.1:5173` that forwards
`/api` requests to it. Open the printed URL. Style sheets and React components
update in place. Changes to other modules, such as the editor controller,
reload the page. Rebuild and restart the dev server after Rust changes.

```sh
npm ci --prefix web
cargo build --locked
npm run dev --prefix web -- /path/to/project
```

All front-end code, tests and build scripts are strict TypeScript. Node.js 22.6
or newer runs the scripts directly. `npm run check --prefix web` checks types
without building.

Before committing, rebuild the embedded bundle and run the checks. The browser
tests require Chrome, TeX Live with `texcount` and `latexpand`, and Pandoc with
`--sandbox` support.

```sh
npm run build --prefix web
cargo build --locked
npm test --prefix web
python3 tests/web.py --texium target/debug/texium
python3 tests/server.py --texium target/debug/texium
```

Icons come from Material Symbols Rounded at the settings hosted LaTeX editors
use. `web/icons.json` maps each component to a symbol. To add one, extract its
glyph with `python3 web/scripts/symbols.py FILLED.woff2 UNFILLED.woff2 web/icons.json
web/scripts/symbols.json`, using the two font files from
`services/web/frontend/fonts/material-symbols` in the Overleaf repository. This needs fontTools and brotli.

## Compatibility and benchmarks

To measure dependency coverage against a local TeX Live installation, run
the following check. Set `TEXIUM_TEXLIVE_ROOT` to select a specific tree.
The check walks the index without installing packages. A complete graph
means every dependency has supported inputs, a matching native component
or an installed collection with its member revisions available.
The audit reads and hashes the required tools from the active installation.
Compilation and file availability require separate checks.

```sh
cargo test --release -p texium-core --locked audit_local_dependency_graph -- --ignored --nocapture
```

The package stress test generates a temporary local repository with cycles,
installs packages concurrently into separate projects sharing one cache,
and restores them with the repository disconnected. It also checks that
simultaneous additions to one project preserve all direct dependencies.
CI uses 32 packages. To run a larger trial locally, use the release binary.

```sh
cargo build --release --locked
python3 tests/package_stress.py --texium target/release/texium --packages 512 --workers 3
```

For an offline end-to-end test, point the following command at an exported
runtime. It imports into a temporary project, adds amsmath and exports the
CLI, runtime and package pins. The test moves the export and renames the
original project. It then runs all three engines with the exported CLI and
`--locked`, checks the recorded input paths and verifies the runtime after
compilation.

```sh
python3 tests/runtime.py --texium target/release/texium --runtime /path/to/paper-runtime
```

Replace `--runtime /path/to/paper-runtime` with `--install` to download a
fresh TeX Live tree in the temporary project. The CI workflow runs this
download test on Linux, macOS and Windows only when manually dispatched.
Pushes and pull requests run Rust checks on all three platforms and the
PDF comparison on Linux.

Build the release binary and run the comparison with Python 3, Poppler's
`pdftotext` and `pdftoppm`, and a TeX installation that includes `amsmath`,
`graphicx`, and BibTeX.

```sh
cargo build --workspace --release --locked
python3 tests/compatibility.py --texium target/release/texium --runs 5
```

Each trial compares Texium with direct `latexmk` on separate copies of the same
academic document. The script checks a fresh build, an unchanged rebuild, and a
rebuild after editing an included section. It verifies references, extracted
text, and page pixels at 120 DPI. It alternates command order across trials and
reports median build times excluding PDF verification. System font and file
caches can persist between trials. Use `--engine xelatex` to select one engine.
The default single trial is a compatibility check.

Run `python3 tests/documents.py --texium target/release/texium` with a local
TeX Live database to compare the academic paper, a KOMA-Script report,
Beamer slides with TikZ, and a Unicode document with direct `latexmk`.
The Unicode fixture uses XeLaTeX and LuaLaTeX. The other fixtures use all
three engines. Each test restores locked packages from a shared cache offline,
checks the sources of selected inputs, and compares text and rendered pages.
The first `build --locked` restores the packages without a separate sync.
The LuaLaTeX run uses the manifest default and the other runs override it.
Use `--fixture slides` to run one document.

On installations without a TeX Live database, use `--local-inputs` as in
Ubuntu CI. This creates a temporary package from selected classes and styles
located by `kpsewhich`. Other dependencies come from the system TeX tree.
This checks offline restoration and input selection without testing the full
TeX Live dependency graph. Use `--system` to skip package restoration entirely.

LuaLaTeX needs a writable font cache. If the TeX Live user cache is
unavailable in a restricted environment, set both `TEXMFVAR` and
`TEXMFCACHE` to the same writable directory before running builds or
comparisons.

## License

Texium is licensed under the [GNU Affero General Public License, version 3](../LICENSE).
Parts of the web editor are adapted from
[Overleaf Community Edition](https://github.com/overleaf/overleaf), which uses the
same license. See [NOTICE](../NOTICE) for attribution. If you distribute Texium, or
let others use a modified version over a network, offer them its source code.

See the
[upstream review](upstreams.md) for the status of every component.
