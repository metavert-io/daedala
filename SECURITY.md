# Security

## Reporting a vulnerability

Please report security problems privately, through GitHub's private vulnerability reporting: open the repository's
**Security** tab and choose **Report a vulnerability**
([direct link](https://github.com/metavert-io/daedala/security/advisories/new)). Do not open a public issue for them.

Say what you found, which version or commit, how to reproduce it and what an attacker could do with it. The maintainers
will acknowledge the report on the advisory, keep you informed while it is fixed, and credit you in the advisory unless
you ask not to be named.

Daedala is at version 0.x: fixes go into the latest release only.

## What Daedala trusts

Daedala runs on your machine with your permissions. Its security model, in plain words:

- **Projects are trusted one by one.** A project's scenes, its own plugins (its `plugins/` folder, or the folder itself
  when its `package.json` says it is a plugin) and the commands in its `daedala.json` (`cli`, the bakes' `run`,
  `page.build`, `page.shot`, `page.run`, `page.dev`) run only in a project you trust on this machine. A folder is a
  project whether or not it has a `daedala.json`: the project a file belongs to is the deepest folder holding it that has
  a `daedala.json`, a `package.json` or a `daedala.plugins.json`, is in your registry, or that you trusted by hand.
  - A project nested in another (its own `daedala.json`, `package.json` or lockfile, or registered on its own) and a
    package installed under one (anything in `node_modules/<name>`) are projects of their own: the enclosing project's
    trust never covers them, since what they run was never in what you trusted. A folder in a trusted project's
    `plugins/` is that project's own plugin, covered by its trust, unless it has a `daedala.json` of its own.
  - One check decides, wherever the code comes from (a command, the console, an agent): before Daedala imports a scene
    or a project's own plugin, or runs a bake, a page build or a page shot, it looks at where that file really is
    (links followed) and requires the project there to be trusted.
  - A file in no project at all never runs through the console or an agent. On the command line it runs only when you
    say so, with `--allow-loose` (or when you trust the folder that holds it: `daedala project trust <dir>`).
  - A program that imports Daedala itself (a bake script, your own script) is yours: what it loads is up to it.
  - A project you make with `daedala init` (or `init --manifest`) is trusted as you make it, once you have seen what it
    runs and said yes.
  - Every command that trusts a project or a plugin (`project trust`, `init`, `init --manifest`, `plugin trust`,
    `plugin new`, and `plugin add` or `install` with `--trust`) first shows what it will trust (a project's commands,
    scenes and plugins, and the package.json scripts its `npm run` commands run; a plugin's files, what it contributes
    and which files changed since it was trusted), then asks in a terminal. `--yes` answers for you; with no terminal
    and no `--yes` nothing is written. What a project or a plugin wrote is shown as plain text (control characters and
    ones that reorder or hide text as `\u` codes), and a project that changes while its review is shown is not trusted.
  - A project added by hand (`daedala project add <dir>`) or found by `daedala project discover` (with or without
    `--add`), or cloned or copied from elsewhere, is not trusted: adding only registers it.
    You can list it and read its manifest and README, but nothing of it is imported or run: not by `find`, `describe`,
    `catalog` or `doctor`, not by a cook, a bake or a page build, not by the console or an agent. `daedala project trust
    <dir>` first shows exactly what will run, then trusts it; the console asks in a dialog that lists the same.
  - Trust is recorded in `~/.daedala/projects.trust.json` by the project's real path, with a fingerprint of what it
    runs: those commands as they are written, the addresses its page is opened at by a page shot or a thumbnail from the
    page (`page.preview` and `page.url`, as well as `page.dev`), its scene globs and the list of its own plugins. When that
    changes (a pull adds a bake, points `page.preview` elsewhere, a plugin folder appears), the project runs nothing until
    you trust it again. Editing a scene or a plugin's code does not change the fingerprint: they are the project's code,
    and the fingerprint is what runs, not what that code does in turn (package.json scripts, a bundler's config). Nor do
    `page.dist` and `page.entry`: they only choose which of the project's own files a browser is served, inside its real
    folder (never a dot file or folder, `node_modules`, `.git` or `.daedala`, on the way to dist or below it, never a link
    out: a manifest whose dist or entry names one is refused, and so is a dist that leads into one), and those files are
    its code too.
  - Daedala's own examples (the built-in projects it registers the first time it lists your projects) and its test
    scenes are trusted as part of the install: Daedala's folder, its `examples/` and its `test/`, nothing else put in
    it, and not a package installed under them (`npm install` in an example makes `node_modules/<name>` a project of its
    own, as anywhere else). A git worktree of a trusted project is trusted while it runs the same things; a worktree counts only when git
    made it (its `.git` file and the repository's `worktrees/` entry point at each other), never because a `.git` file
    says so, and a project's worktrees are listed (and the console opens them) only when they are such worktrees.
- **Scenes are code.** A scene is a JavaScript or TypeScript module; cooking it runs it, and the code ops (`wrangle`,
  `fieldwrangle`, `generate`, `kernel`) run the functions it contains. Trust only projects whose scenes you would run as
  programs.
- **A project's commands are its own.** A trusted project's bakes and page commands run as shell commands, as written.
  What Daedala adds to them (a bake's extra arguments, `page.shot`'s URL and file, the command line the console passes
  to a project's `cli`) reaches them as arguments or environment variables, never as shell text; on Windows, where
  cmd.exe cannot be given them safely, a command that needs them is refused.
- **Plugins are code with full access.** A plugin's ops run in the same process as everything else. Daedala never
  installs a plugin from a scene: `daedala plugin add` pins it (a commit, an exact version or a path), hashes every file,
  and shows what it contributes, looked at in a separate Node process that may read only the plugin's own files, may not
  write, start programs or see your environment (Node's permission model: a seatbelt, not a sandbox; the network stays
  open, and the review says so). Trusting it is a separate, explicit step, recorded per machine. A plugin whose files
  change afterwards (an update, a pull, an edit) is refused until you trust it again, and `daedala plugin trust` first
  says which files changed, then asks: the lockfile and the trust store change only on a yes. A pinned plugin may hold
  no symbolic link that leads out of its files (nor be one, nor sit in a linked folder of a repository), its entry, page modules and checks must be files its hash covers, and its code may
  import only its own hashed files, Daedala, and npm dependencies by name; its npm dependencies are outside its hash, as
  they are outside npm's own lockfile review. Reviewing an npm plugin installs a copy in a private temporary folder: the
  project's `package.json` and `node_modules` change only when you trust it. Describing a project's own plugins runs them,
  so it waits until the project is trusted.
  `daedala plugin install` checks every lockfile entry before fetching anything, and does not fetch repositories on
  this machine (`file://`) that a lockfile names. A git entry's `subdir` must be a real folder of the checkout in
  Daedala's store, reached through no link, every time the entry is used; a checkout `plugin add` fetched only to be
  looked at is removed again when you do not trust it. A project's own `plugins/` folder is the project's code: it loads
  when the project is trusted, and only from inside the project: a `plugins/` that is a link out of it lends the project
  nothing, and a folder in it that is a link to somewhere else is that place's code, which loads (and `plugin show`
  hashes or looks at) only when that place is trusted (and, through MCP, inside the root).
- **The MCP server** (`daedala mcp`) speaks over stdio to the agent that started it. It works inside a root (`--root
  <dir>`, else the project holding the working folder, else the working folder): every path a call names must stay
  inside it, and nothing outside it (links followed) is imported or run, whatever path led there; a project above the
  root lends it no plugins (`plugin` and `catalog` refuse a project whose plugins would come from above the root) and
  vouches for nothing in it: a scene runs only when the project it belongs to (the folder with its `daedala.json` or
  `package.json`) is inside the root, so start the server at the project, as it does by default; and it works from the
  root even when started elsewhere. Git's files outside the root (a `.git` file pointing elsewhere) are not read to show
  a branch. Every path a call names is checked where it really is, and the command then runs on that checked path, not on
  the text the call gave (so a link or a `..` in it cannot lead the command anywhere the check did not see); a path that
  names a file to write (`--out`) must be inside the root, never the root itself, and must name a file (not end in `/`,
  `.` or `..`). The typed tools (`daedala_catalog`, `daedala_inspect`, `daedala_render`, `daedala_test`) check every argument's
  type, range and length before anything runs, from the limits the command line holds to (a render's pixels within
  `RENDER_LIMITS`), and take no argument they do not name. The call's command line is read once, the way the command will read it, and run exactly as checked: each
  checked path goes back at the word it came from. A plugin's command (`plugin run`) gets its own options and words as
  given, read the same one way: its `--out`, `--dir` and `--daedala` are checked as paths (its `--out` may not be a link,
  which the command could write through); what else it takes as a path, and what its code then does with the file system
  itself, is that plugin's, which runs only once you have trusted it. A process a call starts (a bake, a page build or
  shot) is held to the same root, fixed when Daedala first loads in it and kept where every copy of Daedala loaded there
  reads it (a project's own `node_modules/daedala` too): what it imports or runs through Daedala (a scene) must be inside
  the root and a trusted project's, what it reads or writes through Daedala stays inside it, what it lists of your
  projects (`project list`, `show`, `discover`) is inside it, and its command line (a script running `daedala`) does only
  what a call may (no `--allow-loose`, no trusting or adding, no look at a plugin's code you have not trusted). The root
  only narrows there: nothing inside it can clear it or take one above it (a context of its own, an inherited property,
  an MCP server it starts, or removing `DAEDALA_BOX` before it imports another copy of Daedala); a run is held to the
  narrowest of its call's root and its process's; and the root kept is the folder it named when it was given, resolved
  then (by the native realpath, so a link inside the root that leads out, an empty path or a relative one cannot widen
  or clear it: anything but an absolute path is refused, and a root nothing is inside stays so). Every check takes that
  root as it was resolved, never resolving it again, so a folder inside the root narrowed to and later swapped for a link
  cannot lead the checks out; a run's root that is not there yet is a root nothing is inside; and a process the run
  starts is given the root only while it is still the folder the file system names (else a root nothing is inside). Bakes, page builds and page shots start with Daedala's preload, so they take the root before any of their own
  code runs. What that process's own code does with the file system directly, or before any copy of Daedala loads in it
  (a command that starts a process without the preload or the root, a preload of its own that runs first, a change to
  JavaScript's built-ins, or a copy of Daedala older than this version), is the project's code, which runs only once you
  have trusted the project; no root holds it. What Daedala reads and writes for a
  call stays inside the root too, links followed: the project's params file, its plugin lockfile and the plugins it names
  by a path or finds in a `node_modules` folder (one outside the root is not looked at, hashed or loaded), and everything
  in its `.daedala` folder (the cache, the log, graph snapshots, outputs.json). It runs only its actions (scenes,
  project reading inside the root (`project discover` searches the root when given no folder, and refuses one outside
  it), bakes, logs, cache, params, catalog, listing and testing plugins), and nothing through
  it adds, installs or trusts a plugin (adding one runs its code to describe it), trusts or adds a project, answers yes
  for you, starts the console or makes a project. Trusting stays your act, in your terminal or the console.

## The console

`daedala console` serves a web app for your projects. Anyone who can use it can cook scenes and run bakes, which is the
same as running commands as you, so it is locked down by default:

- **This machine only, by default.** It listens on 127.0.0.1 (port 4430) unless you pass `--listen`.
- **Pairing, no passwords.** A browser signs in by typing a pairing code that `daedala console pair` (or Enter in the
  console's terminal) prints: 8 letters and digits, good once, for 10 minutes. `daedala console url` prints a one-time
  sign-in link instead, its code in the link's `#fragment` (which browsers never send to a server, a proxy or a log),
  also good once, for 10 minutes. The console prints a live code at start only on a terminal: run as a service, whose
  output goes to a log, it says to run `daedala console pair`. Wrong codes are limited per client (behind a proxy, the
  address the proxy added: the last in `X-Forwarded-For`), and in total (200 in 10 minutes); the machine the console runs
  on is never locked out by wrong codes sent through the proxy or from elsewhere.
- **Sessions: a cookie and a key.** Each browser gets a session cookie (HttpOnly, SameSite=Strict) and a key that the
  console's own pages keep in their storage and send with every request. A cookie belongs to a host name, not a port, so
  every other server on `localhost` (a project's dev server, another user's) receives the console's cookie; on its own
  it opens nothing but project thumbnails. `daedala console devices` lists the signed-in browsers and `revoke` signs one
  out.
- **The token.** The console's token lives in `~/.daedala/console.json` (or `$DAEDALA_HOME`), readable only by you
  (mode 0600, in a 0700 folder). Scripts send it as `Authorization: Bearer`. It is never put in a URL or on a command
  line (`daedala console --open` opens a one-time link through a private file), and it is masked everywhere it is shown.
  `daedala console rotate` makes a new token and signs every browser out.
- **Every request is checked.** Its Host must be one of the console's own names or one you allowed (against DNS
  rebinding). An API call's Origin must be the very origin the request was addressed to, or the public URL's, exactly;
  calls from another site or another origin of this host are refused (when the request's scheme is known, the Origin's
  must match it), and so is a request that changes something without an Origin header (against cross-site request
  forgery). Behind a reverse proxy, `X-Forwarded-For` and
  `X-Forwarded-Proto` are believed only from a proxy on this machine, and only when one is configured.
- **Nothing of an untrusted project runs.** The console lists it and shows its manifest, and asks you to trust it (a
  styled dialog with what it runs) before it cooks, bakes, builds or serves anything of it. Every command that trusts
  asks first: the console's API runs `project trust`, `init` and `init --manifest`, `plugin trust`, `plugin new`, and
  `plugin add` or `install` with `--trust` (or `--yes`) only for a request that says `confirm: true`, which the console's
  own pages send once you said yes, and which reaches the command as its `--yes`; any other request gets `needs_confirm`.
  Adding a project (`project add`) only registers it.
- **Project pages on another origin.** Projects' built pages are served on a separate port, so a page's scripts can
  never use the console's session or call its API. A page opens from the console (View): the console builds it first
  when it is out of date (opening a page's address never builds or bakes anything), only when you pressed View in the
  console (a link from another site to the console's `/open/<project>` shows where the page stands and waits for its
  button), and hands that browser a one-time
  ticket for that page alone, in the link's `#fragment`, which the page address's own page posts back; the page's
  session cookie is SameSite=Strict, so a link from another site does not carry it. (A page on another port of this
  host is the same site to a browser: it can open the page address with the cookie, as a link would, but not read it;
  its fetches there are refused, and the browser keeps one origin from reading another's page.) Only trusted
  projects' pages are served; no page may be framed; the page address lists no
  projects and says nothing of their builds; a page's files are served only from its built folder (and data a bake wrote
  in its public folder), checked on their real paths (no dot files, no links out), and each is sent from the file opened
  at the path checked (never opened by its name again: a link or a pipe put there since is not what is sent). Pages of
  trusted projects share that
  one origin, so a page could read another trusted project's page that the same browser has opened; projects you have
  not trusted never get there.
- **A page shot.** `daedala shot` runs only a trusted project's page (the console runs it as a job, after its trust
  check; MCP does not run it). A built page is served for the shot alone on 127.0.0.1, at a port the system picks and under
  a path no one can guess, by the same page-file code as the page address (real paths inside dist or the page's public
  folder, no dot files, no links out, each file sent from the descriptor opened where it was checked), GET and HEAD only,
  and stopped once the picture is taken; the served address and its secret are never shown. A running page's address must
  be http or https. The browser is driven over a pipe (no debugging port), in a profile made for the shot and removed
  after; the picture is written inside the project by an exclusive temporary file and a rename, never through a link.
- **Server mode is opt-in.** `--listen 0.0.0.0` (or one of the machine's addresses) lets other machines reach it. Over
  plain HTTP the console warns that sessions can be read on the network: put an HTTPS reverse proxy in front (Caddy,
  nginx, a tunnel, a private network's own HTTPS) and give its address with `--public-url` (and `--public-view-url` for
  the pages), or pass `--tls-cert` and `--tls-key`. Do not expose the console to the open internet.

## Daedala's own files

`~/.daedala` (or `$DAEDALA_HOME`, or `$XDG_DATA_HOME/daedala`) is private to you: the folder 0700, and the console's
token and sessions, the registry and both trust stores 0600. A home an older version left readable by others is made
private again the next time Daedala writes to it. Each of its files is written by an exclusive temporary file at a name
no one can guess, made 0600 before a byte goes in and renamed over the file: never through a link, and never a temporary
file two writers share. Cache files, glTF models, streamed caches and lockfiles from a project
are read with bounds checked before anything is allocated, and without reading anything outside the project. A glTF
accessor is bounded by the bytes behind it (one with no data at all, which stands for zeros, by a small fixed cap), a
model makes at most 16.7 million triangles and places at most 262,144 mesh primitives (empty ones count), names at most
256 buffers, and reads at most 1 GB in all: the model file, each buffer file it names (once, however many buffers name
it, as a plain file) and its data: URIs together, each counted before it is read. A plugin's files are hashed one plain file at a time, each counted
against the plugin's size limit before it is read; `cache --prune --stale` reads a project's copy of Daedala (its folder
and its `src`, inside the project, or where the person who trusts it linked them) the same way: its plain `.js` files
only, within fixed limits.

Files a scene names for its ops go through the same check: `load`'s model, `export`'s `.glb`, `machine`'s `out`, the
liquid op's `cache.dir` and the cache op's `dir` stay inside the scene's project (the folder holding its `daedala.json`,
else the scene's own folder; for a graph built in code, the working folder's), links followed at every step, and,
through MCP, inside the server's root. That holds whatever put the path in the setting: the scene's own text, a param from
`--set` or the params file, or an agent's `set`. Files are written by an exclusive temporary file and a rename, never
through a link, a pipe or a device. `writeImage`, `writeVat` and `writeImpostor`, which a program calls itself, write
where the program says, except within an MCP call, where they stay inside the root. A file written is never the folder it
must stay in. A cache file's size and its whole header are checked (the header's text bounded before it is parsed), and
what it holds is held to the cook's limits, before its body is read (`DGEO_LIMITS`); the console's preview of a node
reads its cache file the same way, held to `GEO_LIMITS`, so an untrusted project's cache cannot make it take the
machine's memory.

Paths are compared in one form: each name as the file system holds it. On macOS and Windows, whose volumes ignore case,
`NODE_MODULES` is `node_modules` and `OUT` is `out` to every check (a package's own trust, a plugin's unhashed folders,
the folders a page never serves). A reader of a file a project or a caller chose (a model, a cache file, a project's own
files and its state: the params file, outputs.json, graph snapshots, the cache index, the run log) opens exactly the path
it checked, never resolving it again, and makes sure once it is open that no link came onto that path since; the writers
of the files ops and scripts make (models, pictures, caches, tracks) and of a project's state make the same sure of the
temporary file they write: once made, after the data goes in, just before the rename and, on POSIX, after it (it may
have no other name and must land at its own name in the folder checked: a hard link to it is refused, and one made, or a
folder swapped, while the data goes in or in the moment before the rename gets the file emptied), and the run log of the
file it adds to. No writer follows a link at its file's own name:
the file is named in its real folder (in the folder a check already resolved, never resolved again), so the rename that
writes it replaces a link there (the run log refuses one); and no folder Daedala makes and fills is a link, each made one at a time in a folder still the one checked (a project's
`.daedala/graphs` and a graph's versions folder, the folders `daedala init`, `plugin new` and `daedala demo` write, demo's
own folder and every folder on the way to it below the working folder, so a repository that ships `out` as a link cannot
lead `daedala demo out/demo` elsewhere; `plugin new` keeps a project's `plugins/` inside the project). The files a person asks for (`init`, `plugin new`, `demo`) are written the same way. What Daedala
removes or renames among the files it keeps for a project (old cache entries, old graph versions, rotated logs) it removes
or renames only as a plain file at its own name, in a folder still the one checked, looked at just before. Those checks
are what holds against a process changing a project's folders while Daedala works in them: at most it makes a read or a
write fail, leaves an empty temporary file or an empty folder where a link it swapped in led, or, in the moment between
Daedala's last look and a removal or a rename (Node has no `openat`, `renameat` or `unlinkat`), has a plain file of that
very name removed, renamed, or replaced by an emptied one where a link it swapped in leads: each needs a process that can
already write where that link leads. On Windows, where a file is closed before its rename, such a process can in that
moment also keep the data a write puts in.

What a scene's settings ask an op to make is bounded the same way, so a param an agent sets through MCP cannot make a cook
take the machine's memory or run without end: every setting is held to `SETTING_LIMITS` and its op's own range or shape
when the graph is built; an op checks what it is about to allocate against the node's limits (`GEO_LIMITS`, or the cook's
own, which no setting raises past) before it allocates it; what it holds while it cooks (its arrays, and what its
solvers and the GPU allocate) is counted the same way, at most four times what its output may hold; and the work the
loops settings drive will do is counted, from the settings before they start or as the work is done, and held to a budget
(`WORK_LIMITS`: steps x cells, walkers x steps, rays, substeps as they are taken...), which only a script's own `cook(g, {
limits: { work } })` raises (at most 64 times), never a setting or an MCP `set`. The counts are the op's own, never a
clock, so a node's result never depends on the machine. Every op and solver counts what it holds this way, the machine
and its regions included (every GPU buffer twice: on the GPU and in the array three.js keeps of it); the repository's
allocation inventory test reads every allocation in the ops and solvers and holds each to a list with why, and in an op
only a fixed size or the output may be made outside the account.

What these bounds do not cover, stated plainly:
- They bound one node. A graph of many nodes may take the sum of what each may (a cook's own `limits` lower them all).
- The account counts what an op says it holds, at four times what its output may: at the default limits that is about
  4 GiB, about the size of V8's whole heap here, so a node within its account can still run a process short of memory
  where most of it is in plain JavaScript objects (a city's network, a route's samples) rather than typed arrays. A
  cook's own lower `limits` lowers both.
- Some budgets could not be both a few minutes at most and ten times the largest real use, because ten times that use
  takes longer than a few minutes by itself; those keep the ten times, and the most they allow takes from about 4 minutes
  (`liquid`, `bake`, `rigid`) to tens of minutes (`cragField`, `cornice`, `sdf`, `glacier`, `mpm`, `machineContacts`,
  `machineRegionBodies`, `machineSteps`). A unit that prices a case lightly (a body starting deep inside a fine mesh in
  `rigid`, many coincident triangles under one ray in `occlusion`) can take longer per unit than measured.
- Code a scene or plugin brings (wrangle, fieldwrangle, generate, the kernel op's code, a plugin's op) runs as written:
  the budgets count its calls, not what it does in each.
- A few loops are bounded by their input's size only, not by a budget: export's corners shared by one point, bevel's
  search when the width is far wider than the mesh, a city network's segments against crowded hash cells, a tensor
  street's steps along a guide of millions of points.

What Daedala keeps for a project, and the files it reads from one on its own account, go through one check that looks at
where each really is (links followed) before it is opened: the project's `daedala.json` and `package.json` (and a
plugin's or a package's `package.json`, inside its own folder), the params file (a plain file inside the project, never a
link), the plugin lockfile, and the project's `.daedala` folder with its cache, cache index, run log, graph snapshots and
outputs record. A link that leads out of the project is not followed, so a project from elsewhere cannot make Daedala
read, write or delete a file outside it (another project's log, your token) by shipping a link: a `daedala.json` that is
a link out of its project is a broken manifest, and nothing of the file it leads to is read or shown. Each path is
resolved once and that result is what is checked and opened. A path is followed the way the operating system follows
it: one name at a time from the left, every link where it is met (relative to the folder really reached), a `..` from
the folder the walk has reached after the links before it, and a link whose target is not there yet to where it leads,
since a file written through it would land there. These files are opened as plain files only (a pipe or a
device is refused at once, never waited on) and read up to a size cap (4 MB for `daedala.json` and `package.json`; the
console's geometry preview reads a project's own cache files, at most 512 MB each); the run log is added to the same
way, never through a link at its name. A test in the repository fails when
code in `src/` reads, writes, makes a folder, changes a mode, lists or runs anything outside these checks without saying
why, however it reaches `node:fs` (an import, a dynamic import, `process.getBuiltinModule`, a require, a name or a
namespace taken from one). One exception, for your
own layout: a project you trust may keep its `.daedala` folder (or its cache) on another disk through a link you made;
Daedala follows it on the command line and in the console, and through MCP only when it stays inside the server's root.
A cache file that is itself a link is never read.

## Upgrading from an earlier build

- **Your projects stay trusted.** The first time this version runs, every project already in your registry (and the git
  worktrees listed under them) is recorded as trusted, as it is then: you added those before project trust existed.
  Projects registered after that by discovery are not.
- **Browsers sign in once more.** Sessions from an older console have no key: sign each browser in again with
  `daedala console pair` (or `daedala console url`'s one-time link). Links with the token in them (`/login?token=`) no
  longer sign anyone in.
- **A project whose own commands changed since** (a bake added, say) asks to be trusted again before it runs.
- **A project with `page.preview` or `page.url`** asks to be trusted again once, after upgrading to 0.1.3: the
  addresses its page is opened at are now part of what is trusted (`daedala init --manifest` writes `page.preview` from
  a project's preview script).
- **A page served from a dot folder or `node_modules`.** Since 0.1.3 a `daedala.json` whose `page.dist` or `page.entry`
  names a dot folder or file (`.output/public`, say), `node_modules`, `.git` or `.daedala` is refused (`bad_manifest`),
  and the console and `daedala shot` never serve a page from one, through a link either: point `page.dist` at the
  build's output in a plain folder.
- **An MCP root inside a project.** `daedala mcp --root <dir>` with a folder below the project's own (its `daedala.json`
  or `package.json` is above the root) no longer runs that project's scenes: give the project's folder as the root (the
  default when the server starts in the project).
- **A folder with its own `package.json` inside a project is its own project.** Scenes kept in such a folder (a `web/`
  page's folder, say, or a `scenes/` folder with a `package.json` of its own) need that folder trusted too: `daedala
  project trust <folder>`. Files under `node_modules` never run as a project's scenes.
- **`export` and `load` stay in the project.** Before this version (0.1.1 included), `export` wrote and `load` read
  wherever their `file` pointed, outside the project and, through MCP, outside the server's root. Now a path that
  leads out of the scene's project (absolute, a `..` that climbs out, a link) is refused with `outside_project` (through
  MCP, `outside_root`); a script that builds a graph in code exports and loads inside its working folder's project. Put
  models in the project, or give a scene file inside the project the graph's `file`.
- **Links out of a project's files.** A params file that is a link, a lockfile or `.daedala` contents that lead out of
  an untrusted project, and anything outside an MCP server's root, are refused with an error saying which file and
  where it leads. A trusted project's `.daedala` (or `.daedala/cache`) linked to another disk keeps working outside MCP.
  A `daedala.json` or `package.json` that is a link out of its project is not read (a link inside the project still
  is), nor is a `plugins/` folder that leads out of it; put the file or folder in the project.
- **Links where Daedala writes.** A project's `.daedala/graphs` that is a link gets no graph snapshots (make it a plain
  folder; a trusted project's `.daedala` linked to another disk still works). `daedala demo` refuses a folder that is a
  link (name the folder it leads to). Through MCP, a plugin command's `--out` that is a link is refused, and `render`'s
  `--out` must end in a file's name. A run log, or one of its rotated files, that is a link stops logging until it is
  deleted.
- **The console's API asks before it makes or trusts a project.** A request that writes a manifest (`init --manifest`)
  or makes a project or a plugin (`init`, `plugin new`) trusts what it makes, so it must say `confirm: true`, as
  trusting already did; without it the console answers 409 `needs_confirm`. Adding a project by hand (`project add`)
  registers it and trusts nothing; the console's trust dialog, which lists what it runs, is where it is trusted.
- **Work budgets.** A scene whose settings ask an op for more work than its budget (`WORK_LIMITS`) fails with
  `over_limit`, naming the product; the budgets are at least ten times the largest real scenes. A script that needs more
  can say `cook(graph, { limits: { work: N } })` (at most 64). The machine's budgets moved there from `MACHINE_WORK`.
- **Memory counted first.** An op whose working arrays, solver buffers or GPU buffers (counted twice, with three.js's
  copy) would pass its node's account fails with `over_limit` ("would ...") before anything is made, where it used to
  allocate and then fail, or run the process out of memory. A few settings have a maximum now: `snap` (network, blocks)
  1000, succession's species overrides 4096, an L-system rule's choices 64, a machine rope's pulleys 256.
- **liquid's sea, jets and fills.** `sea.ocean` is checked as the ocean op checks its own (known keys, `components` 4 to
  512, `swellComponents` at most 64) and each `sea.sides` entry may appear once. A liquid takes at most 64 jets and 256
  fills. A jet is counted as on for the whole of every frame whose time falls in its `[start, stop)`, as the run turns it
  on, so a jet on for less than a frame needs room for a frame of its flow; what the jets emit and the fills lay are
  counted with the run's work.
- **Inside an MCP root, the command line does what an MCP call may.** A bake script (or a page build) started through MCP
  that runs `daedala` with `--allow-loose`, `--trust` or `--yes`, or to trust or add a project or a plugin, make a project
  or start the console, is refused (`not_allowed`); run those in your own terminal.

## Supply chain

Daedala's runtime dependencies are pinned to exact versions in `package.json` and `package-lock.json`. Daedala is not
published to the npm registry: install it from this GitHub repository. A package called `daedala` on the npm registry
is not this project unless this README says so.

- **Install scripts.** Three dependencies run install scripts: `webgpu` (Dawn, for the GPU solvers in Node) fetches the
  prebuilt native library for your platform, and `esbuild` and `fsevents` (macOS only), which come with `vite` for
  building pages, install their native binaries. `npm install --ignore-scripts` skips them; the GPU solvers then have no
  adapter (`daedala doctor` says so) and pages cannot be built, and everything else works. Their own dependencies are
  pinned in `package-lock.json` for an install from this repository.
- **New projects.** `daedala init` in an installed copy writes a dependency on this repository pinned to the release's
  tag (`github:metavert-io/daedala#v<version>`), never the moving default branch.
- **The console's built files.** `dist/console` is built from `console/` and committed. To check it matches the source:
  `cd console && npm ci && npm run build`, then `git diff --exit-code ../dist/console`.
- **Plugins from npm** are installed with `--ignore-scripts`, so fetching one runs none of its code.
